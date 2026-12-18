/**
 * Unit tests for `packages/runtime/src/folder-picker.ts` (`D022` §3, `WOS-149`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  isLocalDesktopPickerSupported,
  pickLocalDesktopFolder,
  type FolderPickerExec,
} from "../src/folder-picker.js";

test("isLocalDesktopPickerSupported detects SSH, CI, and headless Linux sessions", () => {
  assert.equal(isLocalDesktopPickerSupported({}, "darwin"), true);
  assert.equal(isLocalDesktopPickerSupported({}, "win32"), true);
  assert.equal(isLocalDesktopPickerSupported({ DISPLAY: ":0" }, "linux"), true);
  assert.equal(isLocalDesktopPickerSupported({ WAYLAND_DISPLAY: "wayland-0" }, "linux"), true);
  assert.equal(isLocalDesktopPickerSupported({}, "linux"), false);
  assert.equal(isLocalDesktopPickerSupported({ DISPLAY: "  " }, "linux"), false);

  assert.equal(
    isLocalDesktopPickerSupported({ SSH_CONNECTION: "10.0.0.1 12345 10.0.0.2 22" }, "darwin"),
    false,
  );
  assert.equal(isLocalDesktopPickerSupported({ SSH_CLIENT: "10.0.0.1 12345 22" }, "win32"), false);
  assert.equal(
    isLocalDesktopPickerSupported({ SSH_TTY: "/dev/pts/0", DISPLAY: ":0" }, "linux"),
    false,
  );
  assert.equal(isLocalDesktopPickerSupported({ CI: "true" }, "darwin"), false);
  assert.equal(isLocalDesktopPickerSupported({ CI: "false" }, "darwin"), true);
  assert.equal(isLocalDesktopPickerSupported({}, "freebsd"), false);
});

test("pickLocalDesktopFolder invokes osascript on macOS without shell interpolation and handles cancel", async () => {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const execSuccess: FolderPickerExec = async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: "/Users/alice/projects/my-app/\n", stderr: "" };
  };

  const picked = await pickLocalDesktopFolder({
    title: 'Choose "Project" $(rm -rf /)',
    defaultPath: "/Users/alice/projects",
    platform: "darwin",
    env: {},
    execCommand: execSuccess,
  });
  assert.equal(picked, "/Users/alice/projects/my-app");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.command, "osascript");
  assert.equal(calls[0]?.args[0], "-e");
  assert.equal(calls[0]?.args[2], "--");
  assert.equal(calls[0]?.args[3], 'Choose "Project" $(rm -rf /)');
  assert.equal(calls[0]?.args[4], "/Users/alice/projects");

  const execCancel: FolderPickerExec = async () => ({
    code: 1,
    stdout: "",
    stderr: "execution error: User canceled. (-128)",
  });
  const cancelled = await pickLocalDesktopFolder({
    platform: "darwin",
    env: {},
    execCommand: execCancel,
  });
  assert.equal(cancelled, null);

  const execRoot: FolderPickerExec = async () => ({
    code: 0,
    stdout: "/\n",
    stderr: "",
  });
  assert.equal(
    await pickLocalDesktopFolder({ platform: "darwin", env: {}, execCommand: execRoot }),
    "/",
  );
});

test("pickLocalDesktopFolder invokes PowerShell FolderBrowserDialog via stdin on Windows", async () => {
  const calls: Array<{
    command: string;
    args: readonly string[];
    stdin?: string;
    env?: NodeJS.ProcessEnv;
  }> = [];
  const execWin: FolderPickerExec = async (command, args, options) => {
    calls.push({ command, args, stdin: options?.stdin, env: options?.env });
    return { code: 0, stdout: "C:\\Users\\Alice\\repo\\", stderr: "" };
  };

  const picked = await pickLocalDesktopFolder({
    title: "Select folder",
    defaultPath: "C:\\Users\\Alice",
    platform: "win32",
    env: {},
    execCommand: execWin,
  });
  assert.equal(picked, "C:\\Users\\Alice\\repo");
  assert.equal(calls[0]?.command, "powershell.exe");
  assert.deepEqual(calls[0]?.args, [
    "-NoProfile",
    "-NonInteractive",
    "-STA",
    "-Command",
    "-",
  ]);
  assert.ok(calls[0]?.stdin?.includes("System.Windows.Forms.FolderBrowserDialog"));
  assert.equal(calls[0]?.env?.["WIKIWIZ_PICKER_TITLE"], "Select folder");
  assert.equal(calls[0]?.env?.["WIKIWIZ_PICKER_DEFAULT_PATH"], "C:\\Users\\Alice");

  const cancelled = await pickLocalDesktopFolder({
    platform: "win32",
    env: {},
    execCommand: async () => ({ code: 0, stdout: "", stderr: "" }),
  });
  assert.equal(cancelled, null);
});

test("pickLocalDesktopFolder uses zenity and falls back to kdialog on Linux", async () => {
  const calls: string[] = [];
  const execFallback: FolderPickerExec = async (command) => {
    calls.push(command);
    if (command === "zenity") {
      return { code: null, stdout: "", stderr: "not found", errorCode: "ENOENT" };
    }
    return { code: 0, stdout: "/home/alice/docs/\n", stderr: "" };
  };

  const picked = await pickLocalDesktopFolder({
    title: "Pick folder",
    defaultPath: "/home/alice",
    platform: "linux",
    env: { DISPLAY: ":0" },
    execCommand: execFallback,
  });
  assert.equal(picked, "/home/alice/docs");
  assert.deepEqual(calls, ["zenity", "kdialog"]);

  const sshNull = await pickLocalDesktopFolder({
    platform: "linux",
    env: { DISPLAY: ":0", SSH_TTY: "/dev/pts/1" },
    execCommand: async () => {
      throw new Error("should not run on SSH");
    },
  });
  assert.equal(sshNull, null);
});
