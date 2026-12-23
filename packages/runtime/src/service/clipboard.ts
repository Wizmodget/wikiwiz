/**
 * Local-Only OS Clipboard Service (`app.copyText`, `WOS-212`).
 *
 * Bridges sandboxed iframes and restricted Webviews (where `navigator.clipboard.writeText` and
 * `document.execCommand("copy")` are blocked by Permissions-Policy / sandbox rules) onto the
 * local machine's native clipboard utility with:
 * - zero shell interpolation (`execFile` with UTF-8 `stdin`, never `exec`),
 * - bounded execution timeout (`APP_COPY_TEXT_TIMEOUT_MS = 3_000ms`),
 * - zero network calls (`D014`),
 * - fail-open return `{ copied: false, method: "unavailable", reason }` when no OS utility exists.
 */

import { execFile } from "node:child_process";

import { APP_COPY_TEXT_MAX_CHARS } from "../contracts.js";
import type {
  AppCopyTextMethod,
  AppCopyTextParams,
  AppCopyTextResult,
} from "../contracts.js";
import { isAbortError, validationError } from "../errors.js";
import { assertNotAborted } from "../runtime.js";

/** Maximum wall-clock duration allowed for a single OS clipboard binary invocation. */
export const APP_COPY_TEXT_TIMEOUT_MS = 3_000 as const;

export interface ClipboardExecRequest {
  readonly file: string;
  readonly args: readonly string[];
  readonly input: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ClipboardExecOutcome {
  readonly ok: boolean;
  readonly errorCode?: string;
  readonly stderr?: string;
  readonly message?: string;
}

export type ClipboardExecFileFn = (
  request: ClipboardExecRequest,
) => Promise<ClipboardExecOutcome> | ClipboardExecOutcome;

export type CustomCopyTextFn = (
  text: string,
  signal?: AbortSignal,
) => Promise<boolean | AppCopyTextResult> | boolean | AppCopyTextResult;

export interface AppCopyTextServiceOptions {
  /** Injectable command runner for 100% offline deterministic unit tests. */
  readonly execFileImpl?: ClipboardExecFileFn;
  /** Optional host-native clipboard hook (takes precedence over OS binaries when provided). */
  readonly copyText?: CustomCopyTextFn;
  /** Injectable platform selector for deterministic cross-platform unit tests. */
  readonly platform?: NodeJS.Platform;
  /** Bounded timeout in milliseconds per clipboard command (default `3_000`). */
  readonly timeoutMs?: number;
}

interface ClipboardBinaryCandidate {
  readonly method: Exclude<AppCopyTextMethod, "custom" | "unavailable">;
  readonly file: string;
  readonly args: readonly string[];
}

function candidatesForPlatform(platform: NodeJS.Platform): readonly ClipboardBinaryCandidate[] {
  if (platform === "darwin") {
    return [{ method: "pbcopy", file: "pbcopy", args: [] }];
  }
  if (platform === "win32") {
    return [{ method: "clip", file: "clip", args: [] }];
  }
  return [
    { method: "wl-copy", file: "wl-copy", args: [] },
    { method: "xclip", file: "xclip", args: ["-selection", "clipboard"] },
    { method: "xsel", file: "xsel", args: ["--clipboard", "--input"] },
  ];
}

function defaultExecFileImpl(request: ClipboardExecRequest): Promise<ClipboardExecOutcome> {
  assertNotAborted(request.signal);
  return new Promise<ClipboardExecOutcome>((resolve, reject) => {
    try {
      const child = execFile(
        request.file,
        [...request.args],
        {
          timeout: request.timeoutMs,
          windowsHide: true,
          maxBuffer: 64 * 1024,
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        },
        (error, _stdout, stderr) => {
          if (!error) {
            resolve({ ok: true });
            return;
          }
          if (request.signal?.aborted === true || isAbortError(error)) {
            reject(error);
            return;
          }
          const errObj = error as NodeJS.ErrnoException & {
            readonly killed?: boolean;
            readonly code?: string | number;
          };
          const errorCode =
            typeof errObj.code === "string"
              ? errObj.code
              : errObj.killed
                ? "ETIMEDOUT"
                : typeof errObj.code === "number"
                  ? `EXIT_${errObj.code}`
                  : undefined;
          const stderrText = typeof stderr === "string" ? stderr.trim() : "";
          resolve({
            ok: false,
            ...(errorCode !== undefined ? { errorCode } : {}),
            ...(stderrText.length > 0 ? { stderr: stderrText } : {}),
            message: errObj.message,
          });
        },
      );
      if (child.stdin) {
        // Swallow EPIPE if a clipboard utility exits immediately (e.g. headless Linux missing DISPLAY).
        child.stdin.on("error", () => {});
        child.stdin.end(request.input, "utf8");
      }
    } catch (error) {
      if (request.signal?.aborted === true || isAbortError(error)) {
        reject(error);
        return;
      }
      const errObj = error as NodeJS.ErrnoException;
      resolve({
        ok: false,
        ...(typeof errObj?.code === "string" ? { errorCode: errObj.code } : {}),
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

function validateCopyTextParams(params: AppCopyTextParams | undefined): string {
  if (!params || typeof params !== "object" || typeof params.text !== "string") {
    throw validationError("app.copyText `text` must be a non-empty string.", {
      field: "text",
    });
  }
  if (params.text.length === 0) {
    throw validationError("app.copyText `text` must be a non-empty string.", {
      field: "text",
      length: 0,
    });
  }
  if (params.text.length > APP_COPY_TEXT_MAX_CHARS) {
    throw validationError(
      `app.copyText \`text\` exceeds the maximum allowed length of ${APP_COPY_TEXT_MAX_CHARS} characters.`,
      {
        field: "text",
        length: params.text.length,
        maxChars: APP_COPY_TEXT_MAX_CHARS,
      },
    );
  }
  return params.text;
}

/**
 * Handles `app.copyText`: writes validated plain text onto the local OS clipboard without shell
 * interpolation or network I/O, failing open with `{ copied: false, method: "unavailable" }` when
 * no OS clipboard utility is available.
 */
export async function appCopyText(
  params: AppCopyTextParams | undefined,
  signal: AbortSignal | undefined,
  options: AppCopyTextServiceOptions = {},
): Promise<AppCopyTextResult> {
  assertNotAborted(signal);
  const text = validateCopyTextParams(params);

  if (typeof options.copyText === "function") {
    try {
      const outcome = await options.copyText(text, signal);
      assertNotAborted(signal);
      if (typeof outcome === "boolean") {
        return outcome
          ? { copied: true, method: "custom" }
          : { copied: false, method: "unavailable", reason: "Custom clipboard adapter returned false." };
      }
      if (outcome && typeof outcome === "object" && typeof outcome.copied === "boolean") {
        return {
          copied: outcome.copied,
          method: outcome.method ?? (outcome.copied ? "custom" : "unavailable"),
          ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
        };
      }
      return {
        copied: false,
        method: "unavailable",
        reason: "Custom clipboard adapter returned an unrecognized result.",
      };
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) {
        throw error;
      }
      return {
        copied: false,
        method: "unavailable",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const platform = options.platform ?? process.platform;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : APP_COPY_TEXT_TIMEOUT_MS;
  const execImpl = options.execFileImpl ?? defaultExecFileImpl;
  const candidates = candidatesForPlatform(platform);
  const failureReasons: string[] = [];

  for (const candidate of candidates) {
    assertNotAborted(signal);
    try {
      const outcome = await execImpl({
        file: candidate.file,
        args: candidate.args,
        input: text,
        timeoutMs,
        ...(signal !== undefined ? { signal } : {}),
      });
      assertNotAborted(signal);
      if (outcome.ok) {
        return { copied: true, method: candidate.method };
      }
      const detail = outcome.stderr || outcome.errorCode || outcome.message || "failed";
      failureReasons.push(`${candidate.file}: ${detail}`);
    } catch (error) {
      if (signal?.aborted === true || isAbortError(error)) {
        throw error;
      }
      const detail = error instanceof Error ? error.message : String(error);
      failureReasons.push(`${candidate.file}: ${detail}`);
    }
  }

  return {
    copied: false,
    method: "unavailable",
    reason:
      failureReasons.length > 0
        ? failureReasons.join("; ")
        : `No OS clipboard utility available on platform "${platform}".`,
  };
}
