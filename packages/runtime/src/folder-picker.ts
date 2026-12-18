/**
 * Zero-dependency local desktop OS folder picker (`D022` §3).
 *
 * Used by local MCP and DSH host adapters when no Electron/VS Code dialog API is present.
 * Remote/headless sessions (`SSH_*`, `CI`, or Linux without `DISPLAY`/`WAYLAND_DISPLAY`) report
 * `isLocalDesktopPickerSupported() === false` so the UI auto-expands manual path entry.
 */

import { spawn } from "node:child_process";

import { assertNotAborted } from "./runtime.js";

export interface FolderPickerExecOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly stdin?: string;
  readonly signal?: AbortSignal;
}

export interface FolderPickerExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string;
}

export type FolderPickerExec = (
  command: string,
  args: readonly string[],
  options?: FolderPickerExecOptions,
) => Promise<FolderPickerExecResult>;

export interface PickLocalDesktopFolderOptions {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly openLabel?: string;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly execCommand?: FolderPickerExec;
}

function hasNonEmptyEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  const value = env[key];
  return typeof value === "string" && value.trim().length > 0;
}

function isCiEnvironment(env: NodeJS.ProcessEnv): boolean {
  const value = env["CI"];
  if (typeof value !== "string") {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 && normalized !== "0" && normalized !== "false";
}

/**
 * Returns `true` when the current process can safely open a local desktop OS folder dialog.
 * Returns `false` on SSH/headless sessions, CI runners, or Linux sessions without a display.
 */
export function isLocalDesktopPickerSupported(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (
    hasNonEmptyEnv(env, "SSH_CONNECTION") ||
    hasNonEmptyEnv(env, "SSH_CLIENT") ||
    hasNonEmptyEnv(env, "SSH_TTY") ||
    isCiEnvironment(env)
  ) {
    return false;
  }

  if (platform === "darwin" || platform === "win32") {
    return true;
  }
  if (platform === "linux") {
    return hasNonEmptyEnv(env, "DISPLAY") || hasNonEmptyEnv(env, "WAYLAND_DISPLAY");
  }
  return false;
}

function defaultExecCommand(
  command: string,
  args: readonly string[],
  options: FolderPickerExecOptions = {},
): Promise<FolderPickerExecResult> {
  assertNotAborted(options.signal);
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const onAbort = () => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        try {
          assertNotAborted(options.signal);
        } catch (err) {
          reject(err);
        }
      }
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      options.signal?.removeEventListener("abort", onAbort);
      if (settled) {
        return;
      }
      settled = true;
      if (error.code === "ENOENT") {
        resolve({ code: null, stdout, stderr: error.message, errorCode: "ENOENT" });
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort);
      if (settled) {
        return;
      }
      settled = true;
      resolve({ code, stdout, stderr });
    });

    if (options.stdin !== undefined) {
      child.stdin?.write(options.stdin);
    }
    child.stdin?.end();
  });
}

function normalizePickedPath(rawStdout: string, platform: NodeJS.Platform): string | null {
  const trimmed = rawStdout.replace(/[\r\n]+$/u, "").trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (platform === "win32") {
    if (/^[A-Za-z]:\\?$/u.test(trimmed)) {
      return trimmed.length === 2 ? `${trimmed}\\` : trimmed;
    }
    return trimmed.replace(/[\\/]+$/u, "");
  }
  if (trimmed === "/") {
    return "/";
  }
  return trimmed.replace(/\/+$/u, "") || "/";
}

const MACOS_PICKER_SCRIPT = [
  "on run argv",
  "  set promptText to item 1 of argv",
  "  set defaultDir to item 2 of argv",
  '  if promptText is not "" and defaultDir is not "" then',
  "    POSIX path of (choose folder with prompt promptText default location (POSIX file defaultDir))",
  '  else if promptText is not "" then',
  "    POSIX path of (choose folder with prompt promptText)",
  '  else if defaultDir is not "" then',
  "    POSIX path of (choose folder default location (POSIX file defaultDir))",
  "  else",
  "    POSIX path of (choose folder)",
  "  end if",
  "end run",
].join("\n");

const WINDOWS_PICKER_SCRIPT = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
  "if ($env:WIKIWIZ_PICKER_TITLE) { $dialog.Description = $env:WIKIWIZ_PICKER_TITLE }",
  "if ($env:WIKIWIZ_PICKER_DEFAULT_PATH -and (Test-Path -LiteralPath $env:WIKIWIZ_PICKER_DEFAULT_PATH)) {",
  "  $dialog.SelectedPath = $env:WIKIWIZ_PICKER_DEFAULT_PATH",
  "}",
  "$result = $dialog.ShowDialog()",
  "if ($result -eq [System.Windows.Forms.DialogResult]::OK) {",
  "  [Console]::Out.Write($dialog.SelectedPath)",
  "}",
].join("\n");

/**
 * Opens a native OS folder selection dialog and returns the selected directory path, or `null`
 * if the user cancels or no supported local desktop picker is available.
 */
export async function pickLocalDesktopFolder(
  options: PickLocalDesktopFolderOptions = {},
): Promise<string | null> {
  assertNotAborted(options.signal);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (!isLocalDesktopPickerSupported(env, platform)) {
    return null;
  }

  const execCommand = options.execCommand ?? defaultExecCommand;
  const title = options.title?.trim() ?? "";
  const defaultPath = options.defaultPath?.trim() ?? "";

  if (platform === "darwin") {
    const result = await execCommand(
      "osascript",
      ["-e", MACOS_PICKER_SCRIPT, "--", title, defaultPath],
      { env, signal: options.signal },
    );
    assertNotAborted(options.signal);
    if (result.code === 0) {
      return normalizePickedPath(result.stdout, platform);
    }
    // `osascript` exits with 1 and `-128` ("User canceled") when the user cancels.
    if (
      result.code === 1 ||
      result.stderr.includes("-128") ||
      result.stderr.toLowerCase().includes("user canceled") ||
      result.errorCode === "ENOENT"
    ) {
      return null;
    }
    throw new Error(`osascript folder picker failed (${result.code}): ${result.stderr.trim()}`);
  }

  if (platform === "win32") {
    const pickerEnv: NodeJS.ProcessEnv = {
      ...env,
      ...(title.length > 0 ? { WIKIWIZ_PICKER_TITLE: title } : {}),
      ...(defaultPath.length > 0 ? { WIKIWIZ_PICKER_DEFAULT_PATH: defaultPath } : {}),
    };
    const result = await execCommand(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", "-"],
      { env: pickerEnv, stdin: WINDOWS_PICKER_SCRIPT, signal: options.signal },
    );
    assertNotAborted(options.signal);
    if (result.code === 0) {
      return normalizePickedPath(result.stdout, platform);
    }
    if (result.code === 1 || result.errorCode === "ENOENT") {
      return null;
    }
    throw new Error(`PowerShell folder picker failed (${result.code}): ${result.stderr.trim()}`);
  }

  if (platform === "linux") {
    const zenityArgs = [
      "--file-selection",
      "--directory",
      ...(title.length > 0 ? ["--title", title] : []),
      ...(defaultPath.length > 0
        ? ["--filename", defaultPath.endsWith("/") ? defaultPath : `${defaultPath}/`]
        : []),
    ];
    const zenityResult = await execCommand("zenity", zenityArgs, { env, signal: options.signal });
    assertNotAborted(options.signal);
    if (zenityResult.errorCode !== "ENOENT") {
      if (zenityResult.code === 0) {
        return normalizePickedPath(zenityResult.stdout, platform);
      }
      if (zenityResult.code === 1 || zenityResult.code === 5) {
        return null;
      }
      throw new Error(
        `zenity folder picker failed (${zenityResult.code}): ${zenityResult.stderr.trim()}`,
      );
    }

    const kdialogArgs = [
      "--getexistingdirectory",
      defaultPath.length > 0 ? defaultPath : ".",
      ...(title.length > 0 ? ["--title", title] : []),
    ];
    const kdialogResult = await execCommand("kdialog", kdialogArgs, {
      env,
      signal: options.signal,
    });
    assertNotAborted(options.signal);
    if (kdialogResult.errorCode === "ENOENT") {
      return null;
    }
    if (kdialogResult.code === 0) {
      return normalizePickedPath(kdialogResult.stdout, platform);
    }
    if (kdialogResult.code === 1) {
      return null;
    }
    throw new Error(
      `kdialog folder picker failed (${kdialogResult.code}): ${kdialogResult.stderr.trim()}`,
    );
  }

  return null;
}
