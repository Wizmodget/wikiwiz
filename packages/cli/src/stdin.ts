/**
 * Bounded stdin reader for harness entrypoints (`WOS-92`).
 *
 * A `PreToolUse` hook is a short-lived subprocess spawned inside an interactive coding session, so
 * stdin handling has two hard requirements that a plain `for await (const chunk of stdin)` violates:
 *
 * 1. **Never hang the agent.** A harness that opens stdin without closing it (or a human running the
 *    command by hand on a TTY) must not leave the hook blocked forever; the read resolves `null`
 *    after {@link DEFAULT_STDIN_TIMEOUT_MS} and the caller fails open (`D008`).
 * 2. **Never grow without bound.** A pathological payload is capped at {@link DEFAULT_STDIN_MAX_BYTES}
 *    and treated as unreadable rather than buffered into memory.
 *
 * `null` means "no usable payload" (TTY, timeout, overflow, stream error); an empty string means
 * "stdin closed with no bytes", which callers also treat as fail-open.
 */

import type { Readable } from "node:stream";

/** How long a hook waits for its payload before failing open. */
export const DEFAULT_STDIN_TIMEOUT_MS = 5_000;

/** Upper bound on buffered stdin bytes before the payload is rejected. */
export const DEFAULT_STDIN_MAX_BYTES = 4 * 1024 * 1024;

/** Options for {@link readStdinText}. */
export interface ReadStdinTextOptions {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /**
   * Optional completeness probe evaluated after every chunk.
   *
   * A harness that writes a complete payload but leaves `stdin` open would otherwise stall the hook
   * until the timeout. Returning `true` lets the caller proceed immediately; the stream is paused and
   * unref'd so a still-open pipe cannot keep the process alive.
   */
  readonly isComplete?: (text: string) => boolean;
}

/**
 * Reads every byte of `stream` as UTF-8 text, or resolves `null` when the payload is unusable.
 *
 * The stream is destroyed on timeout/overflow so the process can exit; listeners and timer are
 * always released, so a caller never leaks a handle after a failed read.
 */
export async function readStdinText(
  stream: Readable | undefined,
  options: ReadStdinTextOptions = {},
): Promise<string | null> {
  if (stream === undefined) {
    return null;
  }
  const source = stream as Readable & { readonly isTTY?: boolean };
  // A TTY has no piped payload: reading it would block on a human, so fail open immediately.
  if (source.isTTY === true) {
    return null;
  }
  if (source.destroyed === true || source.readableEnded === true) {
    return "";
  }
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.max(1, Math.trunc(options.timeoutMs))
      : DEFAULT_STDIN_TIMEOUT_MS;
  const maxBytes =
    typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes)
      ? Math.max(1, Math.trunc(options.maxBytes))
      : DEFAULT_STDIN_MAX_BYTES;
  const isComplete = options.isComplete;

  return await new Promise<string | null>((resolve) => {
    const chunks: Buffer[] = [];
    let buffered = 0;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      source.removeListener("data", onData);
      source.removeListener("end", onEnd);
      source.removeListener("error", onError);
      source.removeListener("close", onClose);
    };
    const finish = (value: string | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      stopReading();
      resolve(value);
    };
    /**
     * Releases the read side without destroying a still-open stdin: a completed payload means the
     * hook has no further interest, and `unref()` lets the process exit even if the harness keeps the
     * pipe open.
     */
    const stopReading = (): void => {
      try {
        source.pause();
      } catch {
        // Pausing is an optimization; a hostile stream must not turn into a throw.
      }
      const unref = (source as { readonly unref?: () => void }).unref;
      if (typeof unref === "function") {
        try {
          unref.call(source);
        } catch {
          // Same policy as pausing.
        }
      }
    };
    const failAndDestroy = (): void => {
      finish(null);
    };

    const onData = (chunk: Buffer | string): void => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      buffered += buffer.byteLength;
      if (buffered > maxBytes) {
        failAndDestroy();
        return;
      }
      chunks.push(buffer);
      if (isComplete !== undefined) {
        const text = Buffer.concat(chunks).toString("utf8");
        let complete = false;
        try {
          complete = isComplete(text);
        } catch {
          complete = false;
        }
        if (complete) {
          finish(text);
        }
      }
    };
    const onEnd = (): void => {
      finish(Buffer.concat(chunks).toString("utf8"));
    };
    const onError = (): void => {
      finish(null);
    };
    // Some harnesses close the pipe without an `end` event; treat `close` as end-of-payload.
    const onClose = (): void => {
      if (buffered > 0) {
        finish(Buffer.concat(chunks).toString("utf8"));
        return;
      }
      finish("");
    };

    timer = setTimeout(failAndDestroy, timeoutMs);
    source.on("data", onData);
    source.on("end", onEnd);
    source.on("error", onError);
    source.on("close", onClose);
  });
}
