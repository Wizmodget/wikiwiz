#!/usr/bin/env node
/**
 * Executable MCP stdio entry (`wikiwiz-mcp`, `D013`, `WOS-90`).
 *
 * Deliberately three lines of behavior: `@wikiwiz/cli`'s `wikiwiz mcp` command (`WOS-92`) wraps
 * {@link runWikiWizMcpStdio} in-process, and this binary exists so an editor's MCP config can point
 * at `packages/mcp/dist/bin.js` directly without a CLI round-trip.
 *
 * No top-level `await`: the stdio session keeps the event loop alive through its `stdin` listeners,
 * and a rejected promise is reported to `stderr` rather than as an unhandled rejection.
 */

import { runWikiWizMcpStdio } from "./stdio.js";

runWikiWizMcpStdio().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(
      `[wikiwiz-mcp] fatal: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 70;
  },
);
