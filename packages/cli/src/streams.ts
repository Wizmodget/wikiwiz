/**
 * Process boundary for the `wikiwiz` CLI (`WOS-12`).
 *
 * The dispatcher and command modules write through this small interface instead of touching
 * `process` globals, so the CLI stays testable and side-effect free at import time.
 */

/** Minimal write-only stream surface (compatible with `process.stdout` / `process.stderr`). */
export interface CliWriter {
  write(chunk: string): unknown;
}

/** Runtime environment injected by the executable entrypoint. */
export interface CliStreams {
  readonly stdout: CliWriter;
  readonly stderr: CliWriter;
  readonly cwd: string;
}
