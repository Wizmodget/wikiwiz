/**
 * Public barrel for `@wikiwiz/mcp` (`packages/mcp/src/index.ts`).
 *
 * Wave 0 (`WOS-86`) locked every JSON-RPC 2.0 stdio MCP contract here.
 * Wave 2 (`WOS-90`) implements and exports the server, the stdio runner, the 7-tool adapter, the
 * two prompts, the vault resources, and the shared-ledger session plumbing.
 *
 * Harness consumers:
 * - `@wikiwiz/cli` (`WOS-92`) calls {@link runWikiWizMcpStdio} from its `wikiwiz mcp` command and
 *   reads {@link WIKIWIZ_MCP_ACTIVE_SESSION_KEY} from its `wikiwiz hook pre-tool-use` command so a
 *   guarded edit sees the coverage an MCP `wikiwiz_check` recorded.
 */

// ---------------------------------------------------------------------------
// Locked contracts (`WOS-86`)
// ---------------------------------------------------------------------------
export * from "./contracts.js";

// ---------------------------------------------------------------------------
// Framing & JSON-RPC envelopes
// ---------------------------------------------------------------------------
export * from "./jsonrpc.js";

// ---------------------------------------------------------------------------
// Workspace, session identity & shared guardrail coverage
// ---------------------------------------------------------------------------
export * from "./workspace.js";
export * from "./session.js";

// ---------------------------------------------------------------------------
// Turn-1 tripwire map & pull-first protocol prompt
// ---------------------------------------------------------------------------
export * from "./tripwire.js";

// ---------------------------------------------------------------------------
// Transport adapters: 7 canonical tools + SEP-1865 MCP Apps UI, 2 prompts, resources
// ---------------------------------------------------------------------------
export * from "./tools.js";
export * from "./boundary.js";
export * from "./ui-tools.js";
export * from "./app-html.js";
export * from "./prompts.js";
export * from "./resources.js";

// ---------------------------------------------------------------------------
// Server & stdio runtime
// ---------------------------------------------------------------------------
export * from "./server.js";
export * from "./stdio.js";
