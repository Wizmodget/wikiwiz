/**
 * Offline unit tests for OS-native encrypted credential vault (`D023` §3, `WOS-136`).
 *
 * Verifies:
 * - macOS Keychain (`/usr/bin/security -i` via stdin), Windows DPAPI (PowerShell via stdin),
 *   Linux `libsecret` (`secret-tool` via stdin), `vscode-secret-storage`, `env-var-ref`, and
 *   `session-memory` backends.
 * - `api_keys_never_passed_via_cli_argv: true` across every OS backend.
 * - `api_keys_forbid_silent_plaintext_fallback: true`: zero plaintext keys ever hit disk, even
 *   when OS vaults fail on headless environments.
 * - `api_keys_never_returned_over_rpc: true`: `ai.saveApiKey`, `ai.deleteApiKey`, and
 *   `ai.getGlobalSettings` never leak the secret.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";

import {
  createCredentialVault,
  formatApiKeyHint,
  type CredentialCommandInput,
  type HostSecretStorageAdapter,
} from "../src/credential-vault.js";
import { createAiSettingsServiceHandlers } from "../src/service/ai-settings.js";

function makeTempHome(t: TestContext, prefix = "wos136-vault-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function assertNoPlaintextOnDisk(rootDir: string, secret: string): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        const content = fs.readFileSync(fullPath, "utf8");
        assert.equal(
          content.includes(secret),
          false,
          `Plaintext API key leaked into disk file: ${fullPath}`,
        );
      }
    }
  }
}

function assertSecretNotInArgv(calls: readonly CredentialCommandInput[], secret: string): void {
  for (const call of calls) {
    for (const arg of call.args) {
      assert.equal(
        arg.includes(secret),
        false,
        `API key must never appear in CLI argv (${call.command} ${call.args.join(" ")})`,
      );
    }
  }
}

describe("CredentialVault (`D023` §3)", () => {
  it("stores, resolves, and deletes secrets in macOS Keychain via `/usr/bin/security -i` stdin with zero argv secret", async (t) => {
    const homeDir = makeTempHome(t);
    const secret = "AIzaSy-secret-gemini-4f9a";
    const calls: CredentialCommandInput[] = [];
    let storedValue: string | null = null;

    const vault = createCredentialVault({
      homeDir,
      platform: "darwin",
      now: () => "2026-12-16T12:00:00.000Z",
      runCommand: async (input) => {
        calls.push(input);
        assert.equal(input.command, "/usr/bin/security");
        assert.deepEqual(input.args, ["-i"]);
        const stdin = input.stdin ?? "";
        if (stdin.startsWith("add-generic-password")) {
          assert.ok(stdin.includes(secret));
          storedValue = secret;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (stdin.startsWith("find-generic-password")) {
          return storedValue !== null
            ? { exitCode: 0, stdout: `${storedValue}\n`, stderr: "" }
            : { exitCode: 44, stdout: "", stderr: "not found" };
        }
        if (stdin.startsWith("delete-generic-password")) {
          storedValue = null;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "unexpected command" };
      },
    });

    const saved = await vault.saveApiKey({ provider: "gemini", apiKey: secret });
    assert.equal(saved.saved, true);
    assert.equal(saved.credential.hasApiKey, true);
    assert.equal(saved.credential.storageKind, "macos-keychain");
    assert.equal(saved.credential.keyHint, "••••4f9a");
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assertSecretNotInArgv(calls, secret);
    assertNoPlaintextOnDisk(homeDir, secret);

    assert.equal(await vault.resolveApiKey("gemini"), secret);

    const status = await vault.getCredentialStatus("gemini");
    assert.equal(status.hasApiKey, true);
    assert.equal(status.storageKind, "macos-keychain");
    assert.equal(status.keyHint, "••••4f9a");

    const deleted = await vault.deleteApiKey({ provider: "gemini" });
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.credential.hasApiKey, false);
    assert.equal(deleted.credential.storageKind, "none");
    assert.equal(await vault.resolveApiKey("gemini"), null);
  });

  it("stores, resolves, and deletes secrets in Windows DPAPI via PowerShell stdin with encrypted disk ciphertext only", async (t) => {
    const homeDir = makeTempHome(t);
    const secret = "sk-ant-windows-dpapi-9z8y";
    const calls: CredentialCommandInput[] = [];
    const fakeCipher = Buffer.from("dpapi-encrypted-blob", "utf8").toString("base64");

    const vault = createCredentialVault({
      homeDir,
      platform: "win32",
      runCommand: async (input) => {
        calls.push(input);
        assert.equal(input.command, "powershell.exe");
        assert.deepEqual(input.args, ["-NoProfile", "-NonInteractive", "-Command", "-"]);
        const stdin = input.stdin ?? "";
        if (stdin.includes("ProtectedData]::Protect")) {
          assert.ok(stdin.includes(Buffer.from(secret, "utf8").toString("base64")));
          return { exitCode: 0, stdout: `${fakeCipher}\n`, stderr: "" };
        }
        if (stdin.includes("ProtectedData]::Unprotect")) {
          assert.ok(stdin.includes(fakeCipher));
          return { exitCode: 0, stdout: `${secret}\n`, stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const saved = await vault.saveApiKey({ provider: "anthropic", apiKey: secret });
    assert.equal(saved.credential.storageKind, "windows-dpapi");
    assert.equal(saved.credential.keyHint, "••••9z8y");
    assertSecretNotInArgv(calls, secret);
    assertNoPlaintextOnDisk(homeDir, secret);

    const dpapiFile = fs.readFileSync(path.join(homeDir, "credentials.dpapi.json"), "utf8");
    assert.ok(dpapiFile.includes(fakeCipher));
    assert.equal(await vault.resolveApiKey("anthropic"), secret);

    const deleted = await vault.deleteApiKey({ provider: "anthropic" });
    assert.equal(deleted.deleted, true);
    assert.equal(fs.existsSync(path.join(homeDir, "credentials.dpapi.json")), false);
  });

  it("stores, resolves, and deletes secrets in Linux libsecret via `secret-tool` stdin with zero argv secret", async (t) => {
    const homeDir = makeTempHome(t);
    const secret = "sk-linux-libsecret-1a2b";
    const calls: CredentialCommandInput[] = [];
    let storedSecret: string | null = null;

    const vault = createCredentialVault({
      homeDir,
      platform: "linux",
      runCommand: async (input) => {
        calls.push(input);
        assert.equal(input.command, "secret-tool");
        if (input.args[0] === "store") {
          assert.equal(input.stdin, secret);
          storedSecret = input.stdin ?? null;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (input.args[0] === "lookup") {
          return storedSecret !== null
            ? { exitCode: 0, stdout: storedSecret, stderr: "" }
            : { exitCode: 1, stdout: "", stderr: "" };
        }
        if (input.args[0] === "clear") {
          storedSecret = null;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "" };
      },
    });

    const saved = await vault.saveApiKey({ provider: "openai", apiKey: secret });
    assert.equal(saved.credential.storageKind, "linux-libsecret");
    assert.equal(saved.credential.keyHint, "••••1a2b");
    assertSecretNotInArgv(calls, secret);
    assertNoPlaintextOnDisk(homeDir, secret);
    assert.equal(await vault.resolveApiKey("openai"), secret);

    await vault.deleteApiKey({ provider: "openai" });
    assert.equal(await vault.resolveApiKey("openai"), null);
  });

  it("supports pluggable HostSecretStorageAdapter (`vscode-secret-storage`) for WOS-138", async (t) => {
    const homeDir = makeTempHome(t);
    const secret = "sk-vscode-secret-7788";
    const storeMap = new Map<string, string>();
    const secretStorage: HostSecretStorageAdapter = {
      get: async (key) => storeMap.get(key),
      store: async (key, value) => {
        storeMap.set(key, value);
      },
      delete: async (key) => {
        storeMap.delete(key);
      },
    };

    const vault = createCredentialVault({ homeDir, secretStorage });
    assert.equal(vault.detectDefaultStorageKind(), "vscode-secret-storage");

    const saved = await vault.saveApiKey({ provider: "openai", apiKey: secret });
    assert.equal(saved.credential.storageKind, "vscode-secret-storage");
    assert.equal(saved.credential.keyHint, "••••7788");
    assertNoPlaintextOnDisk(homeDir, secret);
    assert.equal(await vault.resolveApiKey("openai"), secret);

    await vault.deleteApiKey({ provider: "openai" });
    assert.equal(storeMap.size, 0);
    assert.equal(await vault.resolveApiKey("openai"), null);
  });

  it("supports zero-disk `env-var-ref` and never writes plaintext when OS vault fails on headless hosts", async (t) => {
    const homeDir = makeTempHome(t);
    const envSecret = "AIzaSy-env-var-ref-c0de";
    const env: NodeJS.ProcessEnv = { GEMINI_API_KEY: envSecret };

    const envVault = createCredentialVault({ homeDir, env });
    const envSaved = await envVault.saveApiKey({
      provider: "gemini",
      preferredStorageKind: "env-var-ref",
      envVarName: "GEMINI_API_KEY",
    });
    assert.equal(envSaved.credential.storageKind, "env-var-ref");
    assert.equal(envSaved.credential.envVarName, "GEMINI_API_KEY");
    assert.equal(envSaved.credential.hasApiKey, true);
    assert.equal(envSaved.credential.keyHint, "••••c0de");
    assert.equal(await envVault.resolveApiKey("gemini"), envSecret);
    assertNoPlaintextOnDisk(homeDir, envSecret);

    // Headless Linux where `secret-tool` fails: auto falls back explicitly to `session-memory`
    // and never writes plaintext to disk.
    const headlessHome = makeTempHome(t, "wos136-headless-");
    const headlessSecret = "sk-headless-session-only-3344";
    const headlessVault = createCredentialVault({
      homeDir: headlessHome,
      platform: "linux",
      runCommand: async () => ({ exitCode: 1, stdout: "", stderr: "Cannot autolaunch D-Bus" }),
    });
    const sessionSaved = await headlessVault.saveApiKey({
      provider: "openai-compatible",
      apiKey: headlessSecret,
    });
    assert.equal(sessionSaved.credential.storageKind, "session-memory");
    assert.equal(sessionSaved.credential.keyHint, "••••3344");
    assertNoPlaintextOnDisk(headlessHome, headlessSecret);
    assert.equal(fs.existsSync(headlessVault.getMetaPath()), false);
    assert.equal(await headlessVault.resolveApiKey("openai-compatible"), headlessSecret);

    // Explicit OS vault preference refuses silent fallback.
    await assert.rejects(
      () =>
        headlessVault.saveApiKey({
          provider: "openai-compatible",
          apiKey: headlessSecret,
          preferredStorageKind: "linux-libsecret",
        }),
      /secret-tool store failed/u,
    );
    assertNoPlaintextOnDisk(headlessHome, headlessSecret);
  });

  it("never returns raw API keys across RPC handlers (`ai.saveApiKey`, `ai.getGlobalSettings`, `ai.deleteApiKey`)", async (t) => {
    const homeDir = makeTempHome(t, "wos136-rpc-vault-");
    const secret = "sk-never-returned-over-rpc-99aa";
    const vault = createCredentialVault({
      homeDir,
      platform: "darwin",
      runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    const service = createAiSettingsServiceHandlers({
      homeDir,
      credentialVault: vault,
    });

    const saveRes = await service.handlers["ai.saveApiKey"]!(
      { provider: "openai", apiKey: secret },
      {},
    );
    assert.equal(JSON.stringify(saveRes).includes(secret), false);
    assert.equal(saveRes.credential.keyHint, formatApiKeyHint(secret));

    const settingsRes = await service.handlers["ai.getGlobalSettings"]!({}, {});
    assert.equal(JSON.stringify(settingsRes).includes(secret), false);
    assert.equal(settingsRes.credential.hasApiKey, true);

    const deleteRes = await service.handlers["ai.deleteApiKey"]!({}, {});
    assert.equal(JSON.stringify(deleteRes).includes(secret), false);
    assert.equal(deleteRes.credential.hasApiKey, false);
  });
});
