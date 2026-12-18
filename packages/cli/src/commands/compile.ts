/**
 * `wikiwiz compile` command (`WOS-12`).
 *
 * Ensures `.wikiwiz/index.sqlite` is current for the resolved canonical Git ref, then executes
 * the deterministic 4-stage `@wikiwiz/core` `ContextCompiler.compile` against the exact same
 * snapshot and derived index. Telemetry is recorded only when the caller allows it; with
 * `--no-telemetry` the CLI performs no operational writes at all (the derived index is
 * gitignored `D001` state).
 */

import { createContextCompiler } from "@wikiwiz/core";
import type { ContextCompileRequest, ContextPack, TelemetryStore } from "@wikiwiz/core";

import type { CompileArgs } from "../args.js";
import { parseCompileArgs } from "../args.js";
import { ensureTrailingNewline, jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";
import {
  openWorkspaceTelemetry,
  readWorkspaceSnapshot,
  rebuildDerivedIndex,
} from "../workspace.js";

/** Executes `wikiwiz compile` and returns its process exit code. */
export function runCompileCommand(args: readonly string[], io: CliStreams): number {
  const parsed: CompileArgs = parseCompileArgs(args, io.cwd);
  if (parsed.help) {
    io.stdout.write(COMPILE_USAGE);
    return 0;
  }

  // Read the snapshot once so the derived index and the compiler consume byte-identical
  // canonical truth (`D001`); the compiler would otherwise re-read the ref and could race a
  // concurrent Git update.
  const snapshot = readWorkspaceSnapshot(parsed);
  const { store } = rebuildDerivedIndex(parsed.workspaceRoot, snapshot);
  let telemetryStore: TelemetryStore | undefined;
  try {
    if (parsed.recordTelemetry) {
      telemetryStore = openWorkspaceTelemetry(parsed.workspaceRoot);
    }
    const compiler = createContextCompiler({
      workspaceRoot: parsed.workspaceRoot,
      vaultSource: { readSnapshot: () => snapshot },
      indexStore: store,
      ...(telemetryStore !== undefined ? { telemetryStore } : {}),
    });
    const request: ContextCompileRequest = {
      scopes: parsed.scopes,
      audiencePosture: parsed.posture,
      ...(parsed.tokenBudget !== undefined ? { tokenBudget: parsed.tokenBudget } : {}),
      ...(parsed.queryText !== undefined ? { queryText: parsed.queryText } : {}),
      ...(parsed.gitRef !== undefined ? { gitRef: parsed.gitRef } : {}),
      callerId: "wikiwiz-cli",
      recordTelemetry: parsed.recordTelemetry,
    };
    const pack: ContextPack = compiler.compile(request);

    io.stdout.write(
      parsed.json ? jsonDocument(pack) : ensureTrailingNewline(pack.renderedMarkdown),
    );
    return 0;
  } finally {
    telemetryStore?.close();
    store.close();
  }
}

export const COMPILE_USAGE = `Usage: wikiwiz compile --scope <namespace:pattern> [options]

Compiles a deterministic, scope-bound ContextPack for a task using the locked
4-stage context compiler (D003 epistemic isolation).

Options:
  --scope <ns:pattern>  Scope selector; repeatable, at least one required
                        (namespace: path|gate|domain|surface|channel|persona)
  --posture <posture>   builder (default) | critic | external-claims
  --budget <tokens>     Token budget (default: 6000)
  --query <text>        Optional natural-language Stage 4 margin-fill query
  --ref <git-ref>       Read the snapshot from this Git ref (default: refs/heads/main)
  --workspace <dir>     Workspace root (default: current directory)
  --no-telemetry        Do not record compile telemetry
  --json                Print the full ContextPack as JSON
  -h, --help            Show this help

Default output is ContextPack.renderedMarkdown.
Exit codes: 0 success, 1 runtime failure, 2 invalid arguments.
`;
