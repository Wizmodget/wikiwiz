/**
 * MCP prompts (`D007`, `D013`).
 *
 * Two prompts, both zero-argument so a client can select them by name with no model-authored
 * parameters:
 *
 * - `wikiwiz-tripwire` — the **live** `<= 250`-token Turn-1 Tripwire Map for the workspace the
 *   server was started in. Re-resolved on every `prompts/get` (never cached across calls), so a
 *   client that pulls it mid-session sees landmines added since the handshake.
 * - `wikiwiz-protocol` — the pull-first workflow: search → read → verify → capture → propose.
 *
 * Both return a single `user`-role message, which is what every MCP client renders into the
 * conversation; a prompt that silently returned `assistant` content would be dropped by most hosts.
 */

import { MCP_CANONICAL_PROMPT_NAMES } from "./contracts.js";
import type {
  McpCanonicalPromptName,
  McpGetPromptResult,
  McpPromptDescriptor,
  McpPromptMessage,
} from "./contracts.js";
import { invalidParams } from "./jsonrpc.js";
import { WIKIWIZ_PROTOCOL_INSTRUCTIONS } from "./tripwire.js";
import type { McpTripwireMap } from "./tripwire.js";

/** Supplies the live tripwire map, or `null` when the server is not inside a WikiWiz vault. */
export type McpTripwireProvider = () => McpTripwireMap | null;

/** The `prompts/list` payload, in locked name order. */
export function listMcpPrompts(): readonly McpPromptDescriptor[] {
  return [
    {
      name: "wikiwiz-tripwire",
      description:
        "Live Turn-1 WikiWiz Tripwire Map for this workspace (<= 250 tokens): zero preloaded docs, the three pull-first moves, governing guardrail IDs, and guarded areas.",
    },
    {
      name: "wikiwiz-protocol",
      description:
        "The WikiWiz pull-first workflow: search, read at L0/L1, verify guardrails before editing, capture live steering, and stage proposals for human ratification.",
    },
  ];
}

function userMessage(text: string): McpPromptMessage {
  return { role: "user", content: { type: "text", text } };
}

/**
 * Resolves one `prompts/get`.
 *
 * An unknown prompt name is `-32602` (`Invalid params`), matching the registered MCP prompt set.
 * A vault-less server still answers `wikiwiz-tripwire` — with an explicit "no vault here" message,
 * because returning an empty prompt would look like a silently broken workspace.
 */
export function getMcpPrompt(
  name: unknown,
  provideTripwire: McpTripwireProvider,
): McpGetPromptResult {
  const promptName = typeof name === "string" ? name.trim() : "";
  if (promptName.length === 0) {
    throw invalidParams(`"prompts/get" requires a non-empty "name"`);
  }
  if (!(MCP_CANONICAL_PROMPT_NAMES as readonly string[]).includes(promptName)) {
    throw invalidParams(
      `unknown prompt "${promptName}"`,
      { name: promptName, available: [...MCP_CANONICAL_PROMPT_NAMES] },
    );
  }

  const canonical = promptName as McpCanonicalPromptName;
  if (canonical === "wikiwiz-protocol") {
    return {
      description: "The WikiWiz pull-first protocol for this workspace.",
      messages: [userMessage(WIKIWIZ_PROTOCOL_INSTRUCTIONS)],
    };
  }

  const map = provideTripwire();
  if (map === null) {
    return {
      description: "No WikiWiz vault is reachable from this server's workspace.",
      messages: [
        userMessage(
          [
            "# WikiWiz: no vault reachable",
            "",
            "This MCP server was started outside a WikiWiz vault (no `.wikiwiz/config.yaml` at or above",
            "its workspace root), so there is no Tripwire Map to publish.",
            "",
            "Start the server inside the repository you want context for, or point it at a vault with",
            "the server's `workspacePath` option.",
          ].join("\n"),
        ),
      ],
    };
  }

  return {
    description: `Live Turn-1 Tripwire Map for ${map.workspaceName} (${map.tokensUsed}/${map.tokenBudget} tokens).`,
    messages: [userMessage(map.text)],
  };
}
