/**
 * `wikiwiz mcp` — stdio MCP server entrypoint for external harnesses (`WOS-92`, `D013`).
 *
 * External coding harnesses (Claude Code, Cursor, Codex, Google Antigravity) consume WikiWiz through
 * a Model Context Protocol stdio server. `@wikiwiz/mcp` already implements the JSON-RPC 2.0 server
 * and its stdio runner (`WOS-90`); this command is only the CLI-shaped door:
 *
 * - `--workspace <dir>` pins the vault the server serves (defaults to the server's own resolution:
 *   `WIKIWIZ_WORKSPACE`, then the process `cwd`, then the nearest vault root).
 * - `--session-id <id>` pins the session identity whose `.wikiwiz/telemetry.sqlite`
 *   `guardrail_coverage` row `wikiwiz hook pre-tool-use` reads (defaults to `WIKIWIZ_SESSION_ID`).
 *
 * **Nothing this command (or the runtime under it) writes may touch `stdout` except JSON-RPC
 * frames.** A single banner or spinner byte corrupts the client connection, so diagnostics go to
 * `stderr` through the server's `onLog`, and this module never prints before or after serving.
 */

import type { Readable, Writable } from "node:stream";

import { runWikiWizMcpStdio } from "@wikiwiz/mcp";

import { parseMcpCommandArgs } from "../args.js";
import type { CliStreams } from "../streams.js";

/** Usage for `wikiwiz mcp`. */
export const MCP_USAGE = `Usage: wikiwiz mcp [options]

Serves WikiWiz pull-first tools and the SEP-1865 MCP Apps workspace UI over MCP JSON-RPC 2.0 on stdin/stdout.

Options:
  --workspace <dir>             WikiWiz vault root (defaults to cwd / nearest vault root / registry)
  --workspace-registry <file>   Workspace registry.json path for multi-workspace switching (D012)
  --session-id <id>             Session identity shared with "wikiwiz hook pre-tool-use"
                                (defaults to WIKIWIZ_SESSION_ID)
  --ui-apps                     Always advertise SEP-1865 MCP Apps UI tools & ui://wikiwiz/workspace
  --no-ui-apps                  Never advertise MCP Apps UI tools (text-only 6-tool surface)
  -h, --help                    Show this help

The server speaks newline-delimited JSON-RPC 2.0. Diagnostics go to stderr only.
`;

/** Injection seams for offline tests (production defaults to the real process streams). */
export interface McpCommandDependencies {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
}

/**
 * Runs the stdio MCP server until the client closes `stdin` (or the process is signalled).
 *
 * Resolves to the process exit code: `0` on a clean end of stream. A malformed client frame is
 * answered with a JSON-RPC error frame, never a non-zero exit.
 */
export async function runMcpCommand(
  argv: readonly string[],
  io: CliStreams,
  dependencies: McpCommandDependencies = {},
): Promise<number> {
  const args = parseMcpCommandArgs(argv, io.cwd);
  if (args.help) {
    io.stdout.write(MCP_USAGE);
    return 0;
  }
  return await runWikiWizMcpStdio({
    ...(args.workspaceRoot !== undefined ? { workspacePath: args.workspaceRoot } : {}),
    ...(args.workspaceRegistryPath !== undefined
      ? { workspaceRegistryPath: args.workspaceRegistryPath }
      : {}),
    ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
    ...(args.uiApps !== undefined ? { uiApps: args.uiApps } : {}),
    autoSweep: { enabled: true },
    stdin: dependencies.stdin ?? process.stdin,
    stdout: dependencies.stdout ?? process.stdout,
    stderr: dependencies.stderr ?? process.stderr,
  });
}
