/**
 * Local-Only OS Clipboard RPC (`app.copyText`, `WOS-212`) Unit & Service Tests.
 *
 * All tests use injectable `execFileImpl` / `copyText` / `platform` so they NEVER mutate the
 * developer's real OS clipboard and run 100% offline with zero network calls (`D014`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  APP_COPY_TEXT_MAX_CHARS,
  APP_COPY_TEXT_METHOD,
  APP_COPY_TEXT_TIMEOUT_MS,
  WikiWizHostError,
  appCopyText,
  createWikiWizHostService,
  isWikiWizRpcMethod,
} from "../src/index.js";
import type { ClipboardExecRequest } from "../src/index.js";
import { seedVault } from "./support/vault-fixture.js";

test("appCopyText validates non-empty string payloads and enforces APP_COPY_TEXT_MAX_CHARS", async () => {
  const calls: ClipboardExecRequest[] = [];
  const fakeExec = (req: ClipboardExecRequest) => {
    calls.push(req);
    return { ok: true };
  };

  await assert.rejects(
    () => appCopyText(undefined, undefined, { execFileImpl: fakeExec, platform: "darwin" }),
    (err: unknown) => err instanceof WikiWizHostError && err.code === "VALIDATION_ERROR",
  );
  await assert.rejects(
    () =>
      appCopyText({ text: 42 as unknown as string }, undefined, {
        execFileImpl: fakeExec,
        platform: "darwin",
      }),
    (err: unknown) => err instanceof WikiWizHostError && err.code === "VALIDATION_ERROR",
  );
  await assert.rejects(
    () => appCopyText({ text: "" }, undefined, { execFileImpl: fakeExec, platform: "darwin" }),
    (err: unknown) => err instanceof WikiWizHostError && err.code === "VALIDATION_ERROR",
  );
  await assert.rejects(
    () =>
      appCopyText({ text: "x".repeat(APP_COPY_TEXT_MAX_CHARS + 1) }, undefined, {
        execFileImpl: fakeExec,
        platform: "darwin",
      }),
    (err: unknown) => err instanceof WikiWizHostError && err.code === "VALIDATION_ERROR",
  );
  assert.equal(calls.length, 0, "invalid inputs must fail before invoking any OS utility");

  // Boundary: exact APP_COPY_TEXT_MAX_CHARS succeeds.
  const maxText = "a".repeat(APP_COPY_TEXT_MAX_CHARS);
  const maxResult = await appCopyText({ text: maxText }, undefined, {
    execFileImpl: fakeExec,
    platform: "darwin",
  });
  assert.deepEqual(maxResult, { copied: true, method: "pbcopy" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.input, maxText);
});

test("appCopyText dispatches platform binaries without shell interpolation and makes zero network calls (D014)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("D014 violation: app.copyText must never call fetch");
  }) as typeof fetch;

  try {
    const shellPayload = `npm install -g wikiwiz; $(rm -rf /) \`whoami\` "quoted" 'single'\nline2`;

    // macOS -> pbcopy
    const darwinCalls: ClipboardExecRequest[] = [];
    const darwinRes = await appCopyText({ text: shellPayload }, undefined, {
      platform: "darwin",
      execFileImpl: (req) => {
        darwinCalls.push(req);
        return { ok: true };
      },
    });
    assert.deepEqual(darwinRes, { copied: true, method: "pbcopy" });
    assert.equal(darwinCalls.length, 1);
    assert.equal(darwinCalls[0]?.file, "pbcopy");
    assert.deepEqual(darwinCalls[0]?.args, []);
    assert.equal(darwinCalls[0]?.input, shellPayload);
    assert.equal(darwinCalls[0]?.timeoutMs, APP_COPY_TEXT_TIMEOUT_MS);

    // Windows -> clip
    const winCalls: ClipboardExecRequest[] = [];
    const winRes = await appCopyText({ text: shellPayload }, undefined, {
      platform: "win32",
      execFileImpl: (req) => {
        winCalls.push(req);
        return { ok: true };
      },
    });
    assert.deepEqual(winRes, { copied: true, method: "clip" });
    assert.equal(winCalls.length, 1);
    assert.equal(winCalls[0]?.file, "clip");
    assert.deepEqual(winCalls[0]?.args, []);
    assert.equal(winCalls[0]?.input, shellPayload);

    // Linux -> wl-copy -> xclip -selection clipboard -> xsel --clipboard --input cascade
    const linuxCalls: ClipboardExecRequest[] = [];
    const linuxXclipRes = await appCopyText({ text: "hello linux" }, undefined, {
      platform: "linux",
      execFileImpl: (req) => {
        linuxCalls.push(req);
        if (req.file === "wl-copy") {
          return { ok: false, errorCode: "ENOENT", message: "spawn wl-copy ENOENT" };
        }
        return { ok: true };
      },
    });
    assert.deepEqual(linuxXclipRes, { copied: true, method: "xclip" });
    assert.deepEqual(
      linuxCalls.map((c) => ({ file: c.file, args: c.args })),
      [
        { file: "wl-copy", args: [] },
        { file: "xclip", args: ["-selection", "clipboard"] },
      ],
    );

    const xselCalls: ClipboardExecRequest[] = [];
    const linuxXselRes = await appCopyText({ text: "hello xsel" }, undefined, {
      platform: "linux",
      execFileImpl: (req) => {
        xselCalls.push(req);
        if (req.file === "xsel") {
          return { ok: true };
        }
        return { ok: false, errorCode: "ENOENT" };
      },
    });
    assert.deepEqual(linuxXselRes, { copied: true, method: "xsel" });
    assert.deepEqual(
      xselCalls.map((c) => ({ file: c.file, args: c.args })),
      [
        { file: "wl-copy", args: [] },
        { file: "xclip", args: ["-selection", "clipboard"] },
        { file: "xsel", args: ["--clipboard", "--input"] },
      ],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("appCopyText fails open with method=unavailable when no OS clipboard binary is usable", async () => {
  const res = await appCopyText({ text: "npm install -g wikiwiz" }, undefined, {
    platform: "linux",
    execFileImpl: (req) => ({
      ok: false,
      errorCode: "ENOENT",
      stderr: `${req.file}: not found`,
    }),
  });
  assert.equal(res.copied, false);
  assert.equal(res.method, "unavailable");
  assert.ok(typeof res.reason === "string" && res.reason.includes("wl-copy"));
  assert.ok(res.reason.includes("xclip"));
  assert.ok(res.reason.includes("xsel"));
});

test("appCopyText propagates AbortSignal cleanly", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      appCopyText({ text: "aborted" }, controller.signal, {
        platform: "darwin",
        execFileImpl: () => ({ ok: true }),
      }),
    (err: unknown) => err instanceof Error && err.name === "AbortError",
  );
});

test("createWikiWizHostService exposes live app.copyText RPC with injectable clipboard seam", async (t) => {
  assert.equal(APP_COPY_TEXT_METHOD, "app.copyText");
  assert.equal(isWikiWizRpcMethod("app.copyText"), true);

  const vault = seedVault(t, {
    workspaceId: "clipboard-test",
    nodes: [{ id: "home", title: "Home", type: "playbook", body: "Home body." }],
  });
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos212-clipboard-home-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const captured: string[] = [];
  const handle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: path.join(homeDir, "registry.json"),
    homeDir,
    copyText: async (text) => {
      captured.push(text);
      return true;
    },
  });
  t.after(() => handle.close());

  const result = await handle.service["app.copyText"](
    { text: "npm install -g wikiwiz" },
    { signal: undefined },
  );
  assert.deepEqual(result, { copied: true, method: "custom" });
  assert.deepEqual(captured, ["npm install -g wikiwiz"]);

  // Also test options-object form (`{ execFileImpl, platform }`) through createWikiWizHostService.
  const execCaptured: ClipboardExecRequest[] = [];
  const handle2 = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: path.join(homeDir, "registry.json"),
    homeDir,
    copyText: {
      platform: "darwin",
      execFileImpl: (req) => {
        execCaptured.push(req);
        return { ok: true };
      },
    },
  });
  t.after(() => handle2.close());

  const result2 = await handle2.service["app.copyText"](
    { text: "npx wikiwiz@latest" },
    { signal: undefined },
  );
  assert.deepEqual(result2, { copied: true, method: "pbcopy" });
  assert.equal(execCaptured.length, 1);
  assert.equal(execCaptured[0]?.file, "pbcopy");
  assert.equal(execCaptured[0]?.input, "npx wikiwiz@latest");
});
