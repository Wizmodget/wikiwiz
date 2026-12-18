/**
 * OS-native encrypted credential vault (`D023` §3, `WOS-136`).
 *
 * Stores BYOK API keys using industry-standard encrypted OS vaults or zero-disk references, never
 * silently falling back to a plaintext file on disk:
 *
 * - Tier 1 (IDE): pluggable {@link HostSecretStorageAdapter} (`vscode-secret-storage`)
 * - Tier 2 (Desktop):
 *   - macOS Keychain (`/usr/bin/security -i`, secret piped via `stdin` only)
 *   - Windows DPAPI (`ProtectedData` scoped to `CurrentUser`, PowerShell via `stdin` only)
 *   - Linux `libsecret` (`secret-tool store` via `stdin` only)
 * - Tier 3 (Zero-disk / Headless):
 *   - Environment variable reference (`env-var-ref` — persists only the variable name)
 *   - Explicit in-memory session storage (`session-memory` — never written to disk)
 *
 * Security invariants (`D023`):
 * - `api_keys_forbid_silent_plaintext_fallback: true`
 * - `api_keys_never_passed_via_cli_argv: true`
 * - `api_keys_never_returned_over_rpc: true`
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  AI_API_KEY_PROVIDERS,
  isAiApiKeyProvider,
  isCredentialStorageKind,
} from "./contracts.js";
import type {
  AiApiKeyProvider,
  AiCredentialStatus,
  AiDeleteApiKeyParams,
  AiDeleteApiKeyResult,
  AiSaveApiKeyParams,
  AiSaveApiKeyResult,
  CredentialStorageKind,
} from "./contracts.js";
import { validationError } from "./errors.js";
import { resolveWikiWizHomeDir } from "./workspace-registry.js";

/** Service identifier used in macOS Keychain and Linux libsecret entries. */
export const WIKIWIZ_CREDENTIAL_SERVICE = "com.wizmodget.wikiwiz" as const;

/** Non-secret metadata file recording storage backend, masked tail hint, and env-var names. */
export const CREDENTIAL_META_FILENAME = "credentials.meta.json" as const;

/** DPAPI-encrypted (never plaintext) Windows credential store filename. */
export const DPAPI_CREDENTIALS_FILENAME = "credentials.dpapi.json" as const;

const CREDENTIAL_COMMAND_TIMEOUT_MS = 10_000 as const;
const ENV_VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/**
 * Host-neutral secret-storage seam (implemented by IDE hosts such as VS Code `SecretStorage`
 * without importing any host SDK inside `@wikiwiz/runtime`).
 */
export interface HostSecretStorageAdapter {
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface CredentialCommandInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

export interface CredentialCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Injectable command runner so tests never touch a developer's real OS keychain. */
export type CredentialCommandRunner = (
  input: CredentialCommandInput,
) => Promise<CredentialCommandResult>;

export interface CreateCredentialVaultOptions {
  /** Override `$WIKIWIZ_HOME` directory (defaults to `resolveWikiWizHomeDir(env)`). */
  readonly homeDir?: string;
  /** Environment dictionary override (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Platform override for cross-platform testing (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Optional host-managed encrypted storage (e.g. `vscode-secret-storage`). */
  readonly secretStorage?: HostSecretStorageAdapter;
  /** Injectable OS command runner (defaults to `spawn` with `shell: false`). */
  readonly runCommand?: CredentialCommandRunner;
  /** Injectable ISO timestamp clock for deterministic tests. */
  readonly now?: () => string;
  /**
   * When `preferredStorageKind` is omitted and OS-native storage is unavailable (headless SSH /
   * Docker), fall back explicitly to in-memory `"session-memory"` instead of throwing. Plaintext
   * disk storage is never used regardless of this flag.
   */
  readonly allowSessionMemoryFallback?: boolean;
}

interface StoredCredentialMetaEntry {
  readonly provider: AiApiKeyProvider;
  readonly storageKind: Exclude<CredentialStorageKind, "none" | "session-memory">;
  readonly keyHint: string | null;
  readonly envVarName?: string | null;
  readonly updatedAt: string;
}

interface CredentialMetaDocument {
  readonly version: 1;
  readonly activeProvider: AiApiKeyProvider | null;
  readonly entries: Partial<Record<AiApiKeyProvider, StoredCredentialMetaEntry>>;
}

interface DpapiEntry {
  readonly cipherText: string;
  readonly keyHint: string | null;
  readonly updatedAt: string;
}

interface DpapiDocument {
  readonly version: 1;
  readonly entries: Partial<Record<AiApiKeyProvider, DpapiEntry>>;
}

interface SessionMemoryEntry {
  readonly provider: AiApiKeyProvider;
  readonly apiKey: string;
  readonly keyHint: string | null;
  readonly updatedAt: string;
}

/** Public credential vault interface consumed by `service/ai-settings.ts` and LLM resolvers. */
export interface CredentialVault {
  saveApiKey(params: AiSaveApiKeyParams): Promise<AiSaveApiKeyResult>;
  deleteApiKey(params?: AiDeleteApiKeyParams): Promise<AiDeleteApiKeyResult>;
  getCredentialStatus(provider?: AiApiKeyProvider | null): Promise<AiCredentialStatus>;
  resolveApiKey(provider?: AiApiKeyProvider | null): Promise<string | null>;
  detectDefaultStorageKind(): CredentialStorageKind;
  getMetaPath(): string;
}

/** Formats a safe masked tail hint such as `"••••4f9a"`, never revealing the full key. */
export function formatApiKeyHint(secret: string | null | undefined): string | null {
  if (typeof secret !== "string") {
    return null;
  }
  const trimmed = secret.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= 4) {
    return "••••";
  }
  if (trimmed.length <= 7) {
    return `••••${trimmed.slice(-2)}`;
  }
  return `••••${trimmed.slice(-4)}`;
}

/** Replaces any occurrence of active secret values in diagnostic text before returning over RPC. */
export function scrubSecretsFromText(
  text: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let sanitized = text;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  return sanitized;
}

function defaultAccountName(provider: AiApiKeyProvider): string {
  return `wikiwiz:${provider}`;
}

function secretStorageKey(provider: AiApiKeyProvider): string {
  return `wikiwiz.ai.apiKey.${provider}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultCredentialCommandRunner(
  input: CredentialCommandInput,
): Promise<CredentialCommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (exitCode: number | null, errText?: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      resolve({
        exitCode,
        stdout,
        stderr: errText ? (stderr ? `${stderr}\n${errText}` : errText) : stderr,
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.command, [...input.args], {
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        ...(input.env !== undefined ? { env: input.env } : {}),
      });
    } catch (error) {
      finish(null, error instanceof Error ? error.message : String(error));
      return;
    }

    const timeoutMs = input.timeoutMs ?? CREDENTIAL_COMMAND_TIMEOUT_MS;
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill error on already-exited child.
      }
      finish(null, `Command timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish(null, error.message);
    });
    child.on("close", (code) => {
      finish(code);
    });

    if (child.stdin) {
      if (input.stdin !== undefined && input.stdin.length > 0) {
        child.stdin.write(input.stdin);
      }
      child.stdin.end();
    }
  });
}

function writePrivateJsonAtomically(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    fs.writeFileSync(tmp, serialized, { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Best-effort cleanup.
    }
    throw error;
  }
}

function readJsonObjectSafe(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function emptyMetaDocument(): CredentialMetaDocument {
  return { version: 1, activeProvider: null, entries: {} };
}

function parseMetaDocument(raw: Record<string, unknown> | null): CredentialMetaDocument {
  if (raw === null) {
    return emptyMetaDocument();
  }
  const activeCandidate = raw["activeProvider"];
  const activeProvider = isAiApiKeyProvider(activeCandidate) ? activeCandidate : null;
  const entriesRaw = isRecord(raw["entries"]) ? raw["entries"] : {};
  const entries: Partial<Record<AiApiKeyProvider, StoredCredentialMetaEntry>> = {};
  for (const provider of AI_API_KEY_PROVIDERS) {
    const entry = entriesRaw[provider];
    if (!isRecord(entry)) {
      continue;
    }
    const kind = entry["storageKind"];
    if (
      !isCredentialStorageKind(kind) ||
      kind === "none" ||
      kind === "session-memory"
    ) {
      continue;
    }
    const keyHint = typeof entry["keyHint"] === "string" ? entry["keyHint"] : null;
    const envVarName = typeof entry["envVarName"] === "string" ? entry["envVarName"] : null;
    const updatedAt =
      typeof entry["updatedAt"] === "string" ? entry["updatedAt"] : new Date(0).toISOString();
    // Explicitly omit any unexpected plaintext secret field if an external editor touched the file.
    entries[provider] = {
      provider,
      storageKind: kind,
      keyHint,
      ...(envVarName !== null ? { envVarName } : {}),
      updatedAt,
    };
  }
  return { version: 1, activeProvider, entries };
}

function readDpapiDocument(filePath: string): DpapiDocument {
  const raw = readJsonObjectSafe(filePath);
  if (raw === null || !isRecord(raw["entries"])) {
    return { version: 1, entries: {} };
  }
  const entries: Partial<Record<AiApiKeyProvider, DpapiEntry>> = {};
  for (const provider of AI_API_KEY_PROVIDERS) {
    const item = raw["entries"][provider];
    if (!isRecord(item)) {
      continue;
    }
    const cipherText = typeof item["cipherText"] === "string" ? item["cipherText"].trim() : "";
    if (cipherText.length === 0) {
      continue;
    }
    entries[provider] = {
      cipherText,
      keyHint: typeof item["keyHint"] === "string" ? item["keyHint"] : null,
      updatedAt:
        typeof item["updatedAt"] === "string" ? item["updatedAt"] : new Date(0).toISOString(),
    };
  }
  return { version: 1, entries };
}

function escapeSecurityInteractiveToken(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

function unauthenticatedStatus(): AiCredentialStatus {
  return {
    hasApiKey: false,
    storageKind: "none",
    keyHint: null,
    envVarName: null,
    provider: null,
    updatedAt: null,
  };
}

/**
 * Creates a host-neutral OS-vault / zero-disk credential vault (`D023` §3).
 */
export function createCredentialVault(
  options: CreateCredentialVaultOptions = {},
): CredentialVault {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir =
    typeof options.homeDir === "string" && options.homeDir.trim().length > 0
      ? path.resolve(options.homeDir.trim())
      : resolveWikiWizHomeDir(env);
  const metaPath = path.join(homeDir, CREDENTIAL_META_FILENAME);
  const dpapiPath = path.join(homeDir, DPAPI_CREDENTIALS_FILENAME);
  const runCommand = options.runCommand ?? defaultCredentialCommandRunner;
  const now = options.now ?? (() => new Date().toISOString());
  const allowSessionMemoryFallback = options.allowSessionMemoryFallback ?? true;

  const sessionMemory = new Map<AiApiKeyProvider, SessionMemoryEntry>();
  let activeSessionProvider: AiApiKeyProvider | null = null;

  const isOsKeychainSuppressed = (): boolean => {
    if (options.runCommand !== undefined) {
      return false;
    }
    const disabled = (env["WIKIWIZ_DISABLE_OS_KEYCHAIN"] ?? "").trim().toLowerCase();
    if (disabled === "1" || disabled === "true") {
      return true;
    }
    if (platform === "darwin") {
      const osHome = typeof env["HOME"] === "string" ? env["HOME"].trim() : "";
      if (osHome.length === 0 || !fs.existsSync(path.join(osHome, "Library", "Keychains"))) {
        return true;
      }
    }
    return false;
  };

  const osNativeStorageKind = (): Exclude<
    CredentialStorageKind,
    "none" | "vscode-secret-storage" | "env-var-ref" | "session-memory"
  > | null => {
    if (isOsKeychainSuppressed()) {
      return null;
    }
    if (platform === "darwin") {
      return "macos-keychain";
    }
    if (platform === "win32") {
      return "windows-dpapi";
    }
    if (platform === "linux") {
      return "linux-libsecret";
    }
    return null;
  };

  const detectDefaultStorageKind = (): CredentialStorageKind => {
    if (options.secretStorage !== undefined) {
      return "vscode-secret-storage";
    }
    return osNativeStorageKind() ?? "session-memory";
  };

  const readMeta = (): CredentialMetaDocument =>
    parseMetaDocument(readJsonObjectSafe(metaPath));

  const writeMeta = (doc: CredentialMetaDocument): void => {
    if (Object.keys(doc.entries).length === 0 && doc.activeProvider === null) {
      try {
        fs.rmSync(metaPath, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
      return;
    }
    writePrivateJsonAtomically(metaPath, doc);
  };

  const storeInOsVault = async (
    kind: "macos-keychain" | "windows-dpapi" | "linux-libsecret",
    provider: AiApiKeyProvider,
    secret: string,
  ): Promise<void> => {
    const account = defaultAccountName(provider);
    if (kind === "macos-keychain") {
      if (platform !== "darwin") {
        throw new Error("macOS Keychain is only available on macOS.");
      }
      if (isOsKeychainSuppressed()) {
        throw new Error("macOS Keychain is unavailable in this environment (disabled or no Keychains directory).");
      }
      const line = [
        "add-generic-password",
        "-U",
        "-a",
        escapeSecurityInteractiveToken(account),
        "-s",
        escapeSecurityInteractiveToken(WIKIWIZ_CREDENTIAL_SERVICE),
        "-w",
        escapeSecurityInteractiveToken(secret),
      ].join(" ");
      const res = await runCommand({
        command: "/usr/bin/security",
        args: ["-i"],
        stdin: `${line}\n`,
        env,
      });
      if (res.exitCode !== 0) {
        throw new Error(
          `macOS Keychain store failed (exit ${String(res.exitCode)}): ${scrubSecretsFromText(res.stderr || res.stdout, [secret]).trim() || "unknown error"}`,
        );
      }
      return;
    }

    if (kind === "linux-libsecret") {
      if (platform !== "linux") {
        throw new Error("Linux libsecret is only available on Linux.");
      }
      const res = await runCommand({
        command: "secret-tool",
        args: [
          "store",
          "--label",
          `WikiWiz AI API Key (${provider})`,
          "service",
          WIKIWIZ_CREDENTIAL_SERVICE,
          "account",
          account,
        ],
        stdin: secret,
        env,
      });
      if (res.exitCode !== 0) {
        throw new Error(
          `Linux secret-tool store failed (exit ${String(res.exitCode)}): ${scrubSecretsFromText(res.stderr || res.stdout, [secret]).trim() || "unknown error"}`,
        );
      }
      return;
    }

    // Windows DPAPI (`CurrentUser`)
    if (platform !== "win32") {
      throw new Error("Windows DPAPI is only available on Windows.");
    }
    const b64Secret = Buffer.from(secret, "utf8").toString("base64");
    const script = [
      "Add-Type -AssemblyName System.Security",
      `$raw = [System.Convert]::FromBase64String('${b64Secret}')`,
      "$enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "[System.Convert]::ToBase64String($enc)",
      "",
    ].join("\n");
    const res = await runCommand({
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", "-"],
      stdin: script,
      env,
    });
    const cipherText = res.stdout.trim();
    if (res.exitCode !== 0 || cipherText.length === 0) {
      throw new Error(
        `Windows DPAPI protect failed (exit ${String(res.exitCode)}): ${scrubSecretsFromText(res.stderr, [secret]).trim() || "unknown error"}`,
      );
    }
    const doc = readDpapiDocument(dpapiPath);
    writePrivateJsonAtomically(dpapiPath, {
      version: 1,
      entries: {
        ...doc.entries,
        [provider]: {
          cipherText,
          keyHint: formatApiKeyHint(secret),
          updatedAt: now(),
        },
      },
    } satisfies DpapiDocument);
  };

  const readFromOsVault = async (
    kind: "macos-keychain" | "windows-dpapi" | "linux-libsecret",
    provider: AiApiKeyProvider,
  ): Promise<string | null> => {
    const account = defaultAccountName(provider);
    if (kind === "macos-keychain") {
      if (platform !== "darwin" || isOsKeychainSuppressed()) {
        return null;
      }
      const line = [
        "find-generic-password",
        "-a",
        escapeSecurityInteractiveToken(account),
        "-s",
        escapeSecurityInteractiveToken(WIKIWIZ_CREDENTIAL_SERVICE),
        "-w",
      ].join(" ");
      const res = await runCommand({
        command: "/usr/bin/security",
        args: ["-i"],
        stdin: `${line}\n`,
        env,
      });
      if (res.exitCode !== 0) {
        return null;
      }
      const value = res.stdout.replace(/\r?\n$/u, "");
      return value.length > 0 ? value : null;
    }

    if (kind === "linux-libsecret") {
      if (platform !== "linux") {
        return null;
      }
      const res = await runCommand({
        command: "secret-tool",
        args: ["lookup", "service", WIKIWIZ_CREDENTIAL_SERVICE, "account", account],
        env,
      });
      if (res.exitCode !== 0) {
        return null;
      }
      const value = res.stdout.replace(/\r?\n$/u, "");
      return value.length > 0 ? value : null;
    }

    if (platform !== "win32") {
      return null;
    }
    const doc = readDpapiDocument(dpapiPath);
    const entry = doc.entries[provider];
    if (entry === undefined || !/^[A-Za-z0-9+/=]+$/u.test(entry.cipherText)) {
      return null;
    }
    const script = [
      "Add-Type -AssemblyName System.Security",
      `$enc = [System.Convert]::FromBase64String('${entry.cipherText}')`,
      "$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "[System.Text.Encoding]::UTF8.GetString($raw)",
      "",
    ].join("\n");
    const res = await runCommand({
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", "-"],
      stdin: script,
      env,
    });
    if (res.exitCode !== 0) {
      return null;
    }
    const value = res.stdout.replace(/\r?\n$/u, "");
    return value.length > 0 ? value : null;
  };

  const deleteFromOsVault = async (
    kind: "macos-keychain" | "windows-dpapi" | "linux-libsecret",
    provider: AiApiKeyProvider,
  ): Promise<void> => {
    const account = defaultAccountName(provider);
    if (kind === "macos-keychain" && platform === "darwin") {
      if (isOsKeychainSuppressed()) {
        return;
      }
      const line = [
        "delete-generic-password",
        "-a",
        escapeSecurityInteractiveToken(account),
        "-s",
        escapeSecurityInteractiveToken(WIKIWIZ_CREDENTIAL_SERVICE),
      ].join(" ");
      await runCommand({
        command: "/usr/bin/security",
        args: ["-i"],
        stdin: `${line}\n`,
        env,
      });
      return;
    }
    if (kind === "linux-libsecret" && platform === "linux") {
      await runCommand({
        command: "secret-tool",
        args: ["clear", "service", WIKIWIZ_CREDENTIAL_SERVICE, "account", account],
        env,
      });
      return;
    }
    if (kind === "windows-dpapi") {
      const doc = readDpapiDocument(dpapiPath);
      if (doc.entries[provider] !== undefined) {
        const nextEntries = { ...doc.entries };
        delete nextEntries[provider];
        if (Object.keys(nextEntries).length === 0) {
          try {
            fs.rmSync(dpapiPath, { force: true });
          } catch {
            // Ignore cleanup failure.
          }
        } else {
          writePrivateJsonAtomically(dpapiPath, { version: 1, entries: nextEntries });
        }
      }
    }
  };

  const removeMetaEntry = (provider: AiApiKeyProvider): void => {
    const meta = readMeta();
    if (meta.entries[provider] === undefined && meta.activeProvider !== provider) {
      return;
    }
    const nextEntries = { ...meta.entries };
    delete nextEntries[provider];
    const remaining = Object.keys(nextEntries) as AiApiKeyProvider[];
    writeMeta({
      version: 1,
      activeProvider:
        meta.activeProvider === provider ? (remaining[0] ?? null) : meta.activeProvider,
      entries: nextEntries,
    });
  };

  const saveApiKey = async (params: AiSaveApiKeyParams): Promise<AiSaveApiKeyResult> => {
    if (!isAiApiKeyProvider(params?.provider)) {
      throw validationError("ai.saveApiKey requires a valid `provider`.", {
        provider: params?.provider,
      });
    }
    const provider = params.provider;
    const preferred = params.preferredStorageKind;
    if (
      preferred !== undefined &&
      (!isCredentialStorageKind(preferred) || (preferred as string) === "none")
    ) {
      throw validationError("ai.saveApiKey received an unsupported `preferredStorageKind`.", {
        preferredStorageKind: preferred,
      });
    }

    const updatedAt = now();

    // Tier 3a: Zero-disk environment variable reference (`env-var-ref`).
    if (preferred === "env-var-ref") {
      const envVarName = typeof params.envVarName === "string" ? params.envVarName.trim() : "";
      if (!ENV_VAR_NAME_PATTERN.test(envVarName)) {
        throw validationError(
          "ai.saveApiKey with `env-var-ref` requires a valid `envVarName` (e.g. GEMINI_API_KEY).",
          { envVarName: params.envVarName },
        );
      }
      sessionMemory.delete(provider);
      const meta = readMeta();
      writeMeta({
        version: 1,
        activeProvider: provider,
        entries: {
          ...meta.entries,
          [provider]: {
            provider,
            storageKind: "env-var-ref",
            keyHint: null,
            envVarName,
            updatedAt,
          },
        },
      });
      const envVal = typeof env[envVarName] === "string" ? env[envVarName].trim() : "";
      const status: AiCredentialStatus = {
        hasApiKey: envVal.length > 0,
        storageKind: "env-var-ref",
        keyHint: formatApiKeyHint(envVal),
        envVarName,
        provider,
        updatedAt,
      };
      return { saved: true, credential: status };
    }

    // All remaining storage backends require a plaintext key in the write-only call, which is
    // immediately vaulted or kept in memory and never echoed back.
    const rawKey = typeof params.apiKey === "string" ? params.apiKey.trim() : "";
    if (rawKey.length === 0) {
      throw validationError("ai.saveApiKey requires a non-empty `apiKey` string.");
    }
    if (/[\r\n\0]/u.test(rawKey)) {
      throw validationError("ai.saveApiKey `apiKey` must not contain newlines or control characters.");
    }
    const keyHint = formatApiKeyHint(rawKey);

    // Tier 3b: Explicit memory-only storage (`session-memory`).
    if (preferred === "session-memory") {
      removeMetaEntry(provider);
      sessionMemory.set(provider, { provider, apiKey: rawKey, keyHint, updatedAt });
      activeSessionProvider = provider;
      return {
        saved: true,
        credential: {
          hasApiKey: true,
          storageKind: "session-memory",
          keyHint,
          envVarName: null,
          provider,
          updatedAt,
        },
      };
    }

    // Tier 1: Host secret storage (`vscode-secret-storage`).
    if (
      preferred === "vscode-secret-storage" ||
      (preferred === undefined && options.secretStorage !== undefined)
    ) {
      if (options.secretStorage === undefined) {
        throw validationError(
          "vscode-secret-storage is not available in this host environment.",
        );
      }
      await options.secretStorage.store(secretStorageKey(provider), rawKey);
      sessionMemory.delete(provider);
      const meta = readMeta();
      writeMeta({
        version: 1,
        activeProvider: provider,
        entries: {
          ...meta.entries,
          [provider]: {
            provider,
            storageKind: "vscode-secret-storage",
            keyHint,
            updatedAt,
          },
        },
      });
      return {
        saved: true,
        credential: {
          hasApiKey: true,
          storageKind: "vscode-secret-storage",
          keyHint,
          envVarName: null,
          provider,
          updatedAt,
        },
      };
    }

    // Tier 2: OS-native encrypted vaults (`macos-keychain` / `windows-dpapi` / `linux-libsecret`).
    const targetOsVault = preferred ?? osNativeStorageKind();
    if (
      targetOsVault === "macos-keychain" ||
      targetOsVault === "windows-dpapi" ||
      targetOsVault === "linux-libsecret"
    ) {
      try {
        await storeInOsVault(targetOsVault, provider, rawKey);
        sessionMemory.delete(provider);
        const meta = readMeta();
        writeMeta({
          version: 1,
          activeProvider: provider,
          entries: {
            ...meta.entries,
            [provider]: {
              provider,
              storageKind: targetOsVault,
              keyHint,
              updatedAt,
            },
          },
        });
        return {
          saved: true,
          credential: {
            hasApiKey: true,
            storageKind: targetOsVault,
            keyHint,
            envVarName: null,
            provider,
            updatedAt,
          },
        };
      } catch (error) {
        // `api_keys_forbid_silent_plaintext_fallback: true`: never write plaintext to disk.
        if (preferred !== undefined || !allowSessionMemoryFallback) {
          throw error;
        }
      }
    }

    // Explicit Tier 3 headless fallback: memory-only for the active process, never plaintext disk.
    removeMetaEntry(provider);
    sessionMemory.set(provider, { provider, apiKey: rawKey, keyHint, updatedAt });
    activeSessionProvider = provider;
    return {
      saved: true,
      credential: {
        hasApiKey: true,
        storageKind: "session-memory",
        keyHint,
        envVarName: null,
        provider,
        updatedAt,
      },
    };
  };

  const deleteApiKey = async (
    params: AiDeleteApiKeyParams = {},
  ): Promise<AiDeleteApiKeyResult> => {
    if (params.provider !== undefined && !isAiApiKeyProvider(params.provider)) {
      throw validationError("ai.deleteApiKey received an invalid `provider`.", {
        provider: params.provider,
      });
    }
    const meta = readMeta();
    const targets: AiApiKeyProvider[] =
      params.provider !== undefined
        ? [params.provider]
        : [
            ...new Set<AiApiKeyProvider>([
              ...(Object.keys(meta.entries) as AiApiKeyProvider[]),
              ...sessionMemory.keys(),
            ]),
          ];

    let deleted = false;
    const nextEntries = { ...meta.entries };

    for (const provider of targets) {
      if (sessionMemory.delete(provider)) {
        deleted = true;
      }
      if (activeSessionProvider === provider) {
        activeSessionProvider = null;
      }
      const entry = meta.entries[provider];
      if (entry !== undefined) {
        deleted = true;
        if (entry.storageKind === "vscode-secret-storage" && options.secretStorage !== undefined) {
          try {
            await options.secretStorage.delete(secretStorageKey(provider));
          } catch {
            // Best-effort secret deletion.
          }
        } else if (
          entry.storageKind === "macos-keychain" ||
          entry.storageKind === "windows-dpapi" ||
          entry.storageKind === "linux-libsecret"
        ) {
          await deleteFromOsVault(entry.storageKind, provider);
        }
        delete nextEntries[provider];
      }
    }

    const remaining = Object.keys(nextEntries) as AiApiKeyProvider[];
    writeMeta({
      version: 1,
      activeProvider:
        params.provider === undefined
          ? null
          : meta.activeProvider === params.provider
            ? (remaining[0] ?? null)
            : meta.activeProvider,
      entries: nextEntries,
    });

    const credential =
      params.provider !== undefined
        ? unauthenticatedStatus()
        : await getCredentialStatus(null);
    return { deleted, credential };
  };

  const resolveTargetProvider = (
    requested?: AiApiKeyProvider | null,
  ): AiApiKeyProvider | null => {
    if (requested !== undefined && requested !== null) {
      return requested;
    }
    if (activeSessionProvider !== null && sessionMemory.has(activeSessionProvider)) {
      return activeSessionProvider;
    }
    const meta = readMeta();
    if (meta.activeProvider !== null && meta.entries[meta.activeProvider] !== undefined) {
      return meta.activeProvider;
    }
    const firstSession = sessionMemory.keys().next();
    if (!firstSession.done) {
      return firstSession.value;
    }
    const firstMeta = Object.keys(meta.entries)[0];
    return isAiApiKeyProvider(firstMeta) ? firstMeta : null;
  };

  const getCredentialStatus = async (
    requestedProvider?: AiApiKeyProvider | null,
  ): Promise<AiCredentialStatus> => {
    const provider = resolveTargetProvider(requestedProvider);
    if (provider === null) {
      return unauthenticatedStatus();
    }

    const inMemory = sessionMemory.get(provider);
    if (inMemory !== undefined) {
      return {
        hasApiKey: true,
        storageKind: "session-memory",
        keyHint: inMemory.keyHint,
        envVarName: null,
        provider,
        updatedAt: inMemory.updatedAt,
      };
    }

    const meta = readMeta().entries[provider];
    if (meta === undefined) {
      return unauthenticatedStatus();
    }

    if (meta.storageKind === "env-var-ref") {
      const envVarName = meta.envVarName ?? null;
      const envVal =
        envVarName !== null && typeof env[envVarName] === "string"
          ? env[envVarName].trim()
          : "";
      return {
        hasApiKey: envVal.length > 0,
        storageKind: "env-var-ref",
        keyHint: formatApiKeyHint(envVal),
        envVarName,
        provider,
        updatedAt: meta.updatedAt,
      };
    }

    return {
      hasApiKey: true,
      storageKind: meta.storageKind,
      keyHint: meta.keyHint,
      envVarName: null,
      provider,
      updatedAt: meta.updatedAt,
    };
  };

  const resolveApiKey = async (
    requestedProvider?: AiApiKeyProvider | null,
  ): Promise<string | null> => {
    const provider = resolveTargetProvider(requestedProvider);
    if (provider === null) {
      return null;
    }

    const inMemory = sessionMemory.get(provider);
    if (inMemory !== undefined) {
      return inMemory.apiKey;
    }

    const meta = readMeta().entries[provider];
    if (meta === undefined) {
      return null;
    }

    if (meta.storageKind === "env-var-ref") {
      const envVarName = meta.envVarName ?? null;
      if (envVarName === null) {
        return null;
      }
      const envVal = typeof env[envVarName] === "string" ? env[envVarName].trim() : "";
      return envVal.length > 0 ? envVal : null;
    }

    if (meta.storageKind === "vscode-secret-storage") {
      if (options.secretStorage === undefined) {
        return null;
      }
      const secret = await options.secretStorage.get(secretStorageKey(provider));
      return typeof secret === "string" && secret.trim().length > 0 ? secret.trim() : null;
    }

    return readFromOsVault(meta.storageKind, provider);
  };

  return {
    saveApiKey,
    deleteApiKey,
    getCredentialStatus,
    resolveApiKey,
    detectDefaultStorageKind,
    getMetaPath: () => metaPath,
  };
}
