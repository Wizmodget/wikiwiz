#!/usr/bin/env node
/**
 * `@wikiwiz/cli` executable entrypoint (`WOS-12`, `WOS-20`).
 *
 * Thin process integration around the dependency-free dispatcher: parses nothing itself,
 * forwards `argv`, stdout/stderr, and the working directory, then sets the exit code. No
 * network access and no external CLI libraries (`D004`). Top-level `await` keeps the process
 * alive until the asynchronous metabolism commands (`harvest` / `garden`) settle, so the exit
 * code and flushed streams are always correct.
 */

import { runCli } from "./cli.js";

const exitCode = await runCli(process.argv.slice(2), {
  stdout: { write: (chunk: string) => process.stdout.write(chunk) },
  stderr: { write: (chunk: string) => process.stderr.write(chunk) },
  cwd: process.cwd(),
});

process.exitCode = exitCode;
