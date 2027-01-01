/**
 * `wikiwiz` headless CLI dispatcher (`WOS-12`, extended by `WOS-20`).
 *
 * A deliberately thin, dependency-free front end over `@wikiwiz/core`:
 * - `wikiwiz verify`    — canonical `wizos-core-v1` graph verification (`D001`)
 * - `wikiwiz index`     — disposable derived-index + operational sidecar bootstrap
 * - `wikiwiz compile`   — deterministic 4-stage scope-bound `context.compile`
 * - `wikiwiz harvest`   — Speed 1 Daily `Economy` Receipt & Session Harvester
 * - `wikiwiz garden`    — Speed 2 Weekly `Frontier` Epistemic Gardener
 * - `wikiwiz mcp`       — stdio MCP server for external harnesses (`WOS-92`)
 * - `wikiwiz hook`      — lifecycle bridges for external harnesses (`WOS-92`, `D015`)
 * - `wikiwiz distill`   — out-of-band Engine 2 distillation (`D015`)
 * - `wikiwiz sync`      — isolated-index `wiki/`-only Git commit (`D015`)
 * - `wikiwiz doctor`    — offline install/capability check (`D015`)
 *
 * Exit-code contract: `0` success, `1` verification failure / runtime failure, `2` invalid CLI
 * arguments (the locked `wikiwiz verify` contract). Errors never leak stack traces to callers.
 */

import { CliUsageError, USAGE_EXIT_CODE } from "./args.js";
import type { CliStreams } from "./streams.js";

async function readCliVersion(): Promise<string> {
  try {
    const { readFileSync } = await import("node:fs");
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fall back to the release version if package.json is unavailable.
  }
  return "1.2.0";
}

export const USAGE = `WikiWiz by Wizmodget
Usage: wikiwiz <command> [options]

Headless WikiWiz context engine.

Commands:
  verify    Verify the canonical knowledge graph (exit 0 valid / 1 errors / 2 bad args)
  index     Rebuild the disposable .wikiwiz/index.sqlite derived index
  compile   Compile a deterministic scope-bound ContextPack
  sweep     Run the full Sweeper (transcripts, commits, corpus audits, Home drift, D023 AI)
  harvest   Run the Speed 1 daily receipt/session harvester (stages Context Diffs)
  garden    Run the Speed 2 weekly epistemic gardener (drift, formalization, meta-learning)
  mcp       Serve WikiWiz tools and MCP Apps UI over MCP JSON-RPC 2.0 on stdin/stdout
  hook      Harness lifecycle bridges (subcommands: session-start, pre-tool-use, post-tool-use, stop)
  distill   Run out-of-band Engine 2 distillation over harness transcripts (SessionEnd / manual)
  sync      Commit only uncommitted wiki/ changes with an isolated Git index
  doctor    Inspect installed hooks, MCP wiring, skill parity, and the 7-pillar capture matrix
  install   Install a harness integration (full: antigravity, codex, vscode; headless: claude-code, claude-desktop, cursor, grok-build, kiro; deprecated: windsurf, cline)
  update    Check for or apply a newer WikiWiz release (zero-identifier, 4h local cache; --apply updates in place)
  workspace Manage registered workspaces in ~/.wikiwiz/registry.json (subcommands: add, list, rename, remove)

Run "wikiwiz <command> --help" for command-specific options.
`;

async function dispatch(argv: readonly string[], io: CliStreams): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined) {
    throw new CliUsageError("missing command");
  }
  if (command === "help" || command === "-h" || command === "--help") {
    io.stdout.write(USAGE);
    return 0;
  }
  if (command === "--version" || command === "-v") {
    io.stdout.write(`WikiWiz by Wizmodget v${await readCliVersion()}\n`);
    return 0;
  }
  // Commands load lazily so a hot-path entrypoint (`wikiwiz hook pre-tool-use`, `wikiwiz mcp`) never
  // pays for the compiler, harvester, and gardener module graph it does not use. The hook runs before
  // every mutation a coding harness makes, so this is a per-tool-call latency budget, not a one-off.
  switch (command) {
    case "verify": {
      const { runVerifyCommand } = await import("./commands/verify.js");
      return runVerifyCommand(rest, io);
    }
    case "index": {
      const { runIndexCommand } = await import("./commands/build-index.js");
      return runIndexCommand(rest, io);
    }
    case "compile": {
      const { runCompileCommand } = await import("./commands/compile.js");
      return runCompileCommand(rest, io);
    }
    case "sweep": {
      const { runSweepCommand } = await import("./commands/sweep.js");
      return runSweepCommand(rest, io);
    }
    case "harvest": {
      const { runHarvestCommand } = await import("./commands/harvest.js");
      return runHarvestCommand(rest, io);
    }
    case "garden": {
      const { runGardenCommand } = await import("./commands/garden.js");
      return runGardenCommand(rest, io);
    }
    case "mcp": {
      const { runMcpCommand } = await import("./commands/mcp.js");
      return runMcpCommand(rest, io);
    }
    case "hook": {
      const { runHookCommand } = await import("./commands/hook.js");
      return runHookCommand(rest, io);
    }
    case "distill": {
      const { runDistillCommand } = await import("./commands/distill.js");
      return runDistillCommand(rest, io);
    }
    case "sync": {
      const { runSyncCommand } = await import("./commands/sync.js");
      return runSyncCommand(rest, io);
    }
    case "doctor": {
      const { runDoctorCommand } = await import("./commands/doctor.js");
      const exitCode = await runDoctorCommand(rest, io);
      if (exitCode === 0) {
        const { maybePrintPassiveUpdateNotice } = await import("./update-notice.js");
        await maybePrintPassiveUpdateNotice("doctor", rest, io);
      }
      return exitCode;
    }
    case "install": {
      const { runInstallCommand } = await import("./commands/install.js");
      const exitCode = await runInstallCommand(rest, io);
      if (exitCode === 0) {
        const { maybePrintPassiveUpdateNotice } = await import("./update-notice.js");
        await maybePrintPassiveUpdateNotice("install", rest, io);
      }
      return exitCode;
    }
    case "update": {
      const { runUpdateCommand } = await import("./commands/update.js");
      return runUpdateCommand(rest, io);
    }
    case "workspace": {
      const { runWorkspaceCommand } = await import("./commands/workspace.js");
      return runWorkspaceCommand(rest, io);
    }
    default:
      throw new CliUsageError(`unknown command "${command}"`);
  }
}

/**
 * Runs the CLI against an explicit stream environment and returns its process exit code.
 *
 * Kept free of `process` globals so the entrypoint owns process integration and tests can
 * exercise the dispatcher directly if needed. Asynchronous because the metabolism commands
 * await `@wikiwiz/core` scans; every other command completes synchronously.
 */
export async function runCli(argv: readonly string[], io: CliStreams): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (error) {
    if (error instanceof CliUsageError) {
      io.stderr.write(`wikiwiz: ${error.message}\n\n${USAGE}`);
      return USAGE_EXIT_CODE;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`wikiwiz: ${message}\n`);
    return 1;
  }
}
