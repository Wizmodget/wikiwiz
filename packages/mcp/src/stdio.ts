/**
 * `@wikiwiz/mcp` stdio entry point (`D013`, `WOS-90`).
 *
 * The only thing this module adds over `server.connect()` is the process contract an MCP client
 * depends on:
 *
 * 1. Frames go to `stdout`; **diagnostics go to `stderr`**. `onLog` defaults to a stderr sink, so a
 *    server that logs a Git failure can never corrupt a JSON-RPC frame. This is the structural
 *    guarantee behind the "0 non-JSON-RPC bytes on stdout" acceptance criterion.
 * 2. `SIGINT` / `SIGTERM` close the session cleanly (aborts in-flight work, releases
 *    `.wikiwiz/*.sqlite` handles) instead of leaving a half-written sidecar behind.
 * 3. EOF on `stdin` is a normal shutdown: the server resolves after the last response frame is
 *    flushed, so a client that closes the pipe still sees every reply it is owed.
 */

import type { Readable, Writable } from "node:stream";

import { createWikiWizMcpServer } from "./server.js";
import type {
  WikiWizMcpServer,
  WikiWizMcpServerDependencies,
} from "./server.js";
import type { WikiWizMcpServerOptions } from "./contracts.js";

/** Prefix on every diagnostic line (stderr only, never stdout). */
export const MCP_STDERR_LOG_PREFIX = "[wikiwiz-mcp]" as const;

/** Options for {@link runWikiWizMcpStdio}. */
export interface RunWikiWizMcpStdioOptions extends WikiWizMcpServerOptions {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
  /** Dependency-injection seam for the offline child-process test (see `server.ts`). */
  readonly dependencies?: WikiWizMcpServerDependencies;
}

/**
 * Builds a `onLog` sink that writes one line per diagnostic to `stderr`.
 *
 * Never throws: a closed/behind stderr must not abort a tool call.
 */
export function createStderrLogger(
  stderr: Writable,
): (level: "debug" | "info" | "warn" | "error", message: string) => void {
  return (level, message) => {
    try {
      stderr.write(`${MCP_STDERR_LOG_PREFIX} ${level}: ${message}\n`);
    } catch {
      // Diagnostics are best-effort by definition.
    }
  };
}

/**
 * Runs a WikiWiz MCP server over a `Readable`/`Writable` pair (defaults: `process.stdin` /
 * `process.stdout`, diagnostics to `process.stderr`).
 *
 * Resolves to the process exit code (`0` on clean EOF/shutdown). Never resolves to a non-zero code:
 * a broken *client* connection is a normal end of stream for a stdio server, and a protocol error is
 * already reported as an error frame.
 */
export async function runWikiWizMcpStdio(
  options: RunWikiWizMcpStdioOptions = {},
): Promise<number> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const log = options.onLog ?? createStderrLogger(stderr);

  const server: WikiWizMcpServer = createWikiWizMcpServer(
    { ...options, onLog: log },
    options.dependencies ?? {},
  );

  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
  const onSignal = (): void => {
    log("info", "shutting down on signal");
    void server.close();
  };
  for (const signal of signals) {
    process.on(signal, onSignal);
  }

  const connection = server.connect(stdin, stdout);
  log(
    "info",
    `serving ${server.serverInfo.name}@${server.serverInfo.version} (${
      server.workspacePath ?? "no vault"
    }, session ${server.sessionId})`,
  );

  try {
    await connection.done;
    return 0;
  } finally {
    for (const signal of signals) {
      process.removeListener(signal, onSignal);
    }
    await connection.close();
    await server.close();
  }
}
