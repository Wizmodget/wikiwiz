/**
 * MCP prompts (`D007`, `D013`).
 *
 * All prompts are zero-argument so a client or user can pick them directly from the host's prompt
 * menu (such as Claude Desktop's `+ → Plugins`) with no model-authored parameters:
 *
 * - `open-wikiwiz` / `review-inbox` (advertised when SEP-1865 MCP Apps UI is negotiated) — one-click
 *   plain-English UI launchers instructing the model to invoke `wikiwiz_open`.
 * - `wikiwiz-tripwire` — the **live** `<= 250`-token Turn-1 Tripwire Map for the workspace the
 *   server was started in. Re-resolved on every `prompts/get` (never cached across calls), so a
 *   client that pulls it mid-session sees landmines added since the handshake.
 * - `wikiwiz-protocol` — the pull-first workflow: search → read → verify → capture → propose.
 *
 * Every prompt returns a single `user`-role message, which is what every MCP client renders into the
 * conversation; a prompt that silently returned `assistant` content would be dropped by most hosts.
 */

import { MCP_ALL_PROMPT_NAMES } from "./contracts.js";
import type {
  McpGetPromptResult,
  McpPromptDescriptor,
  McpPromptMessage,
  McpPromptName,
} from "./contracts.js";
import { invalidParams } from "./jsonrpc.js";
import { WIKIWIZ_PROTOCOL_INSTRUCTIONS } from "./tripwire.js";
import type { McpTripwireMap } from "./tripwire.js";

/** Supplies the live tripwire map, or `null` when the server is not inside a WikiWiz vault. */
export type McpTripwireProvider = () => McpTripwireMap | null;

export interface ListMcpPromptsOptions {
  /** Include SEP-1865 UI launcher prompts (`open-wikiwiz`, `review-inbox`) ahead of protocol prompts. */
  readonly includeUiApps?: boolean;
}

/** The `prompts/list` payload, in locked name order. */
export function listMcpPrompts(options: ListMcpPromptsOptions = {}): readonly McpPromptDescriptor[] {
  const uiPrompts: readonly McpPromptDescriptor[] =
    options.includeUiApps === true
      ? [
          {
            name: "open-wikiwiz",
            title: "Open WikiWiz",
            description:
              "Open your project's interactive WikiWiz workspace (Home, docs, Inbox, and System flow).",
          },
          {
            name: "review-inbox",
            title: "Review WikiWiz Inbox",
            description:
              "Open the WikiWiz Ratification Inbox to review and approve pending Context Diff drafts.",
          },
        ]
      : [];

  return [
    ...uiPrompts,
    {
      name: "wikiwiz-tripwire",
      title: "WikiWiz Tripwire Map",
      description:
        "Live Turn-1 WikiWiz Tripwire Map for this workspace (<= 250 tokens): zero preloaded docs, the three pull-first moves, governing guardrail IDs, and guarded areas.",
    },
    {
      name: "wikiwiz-protocol",
      title: "WikiWiz Pull-First Protocol",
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
  if (!(MCP_ALL_PROMPT_NAMES as readonly string[]).includes(promptName)) {
    throw invalidParams(
      `unknown prompt "${promptName}"`,
      { name: promptName, available: [...MCP_ALL_PROMPT_NAMES] },
    );
  }

  const canonical = promptName as McpPromptName;
  if (canonical === "open-wikiwiz") {
    return {
      description: "Open the interactive WikiWiz workspace.",
      messages: [
        userMessage(
          'Open the WikiWiz workspace now by calling `wikiwiz_open` with `{ "target": "home" }`. Keep any text reply brief.',
        ),
      ],
    };
  }
  if (canonical === "review-inbox") {
    return {
      description: "Open the WikiWiz Ratification Inbox to review pending drafts.",
      messages: [
        userMessage(
          'Open the WikiWiz Ratification Inbox now by calling `wikiwiz_open` with `{ "target": "inbox" }`. Keep any text reply brief.',
        ),
      ],
    };
  }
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
