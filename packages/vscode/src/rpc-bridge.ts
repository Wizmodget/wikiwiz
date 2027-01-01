/**
 * Node.js `>= 22.5.0` Discovery & Stdio RPC Bridge for `@wikiwiz/vscode` (`WOS-95`, `D013`).
 *
 * Modern Code-OSS editors (VS Code `>= 1.100`, recent Cursor / Antigravity builds) embed Electron
 * runtimes that ship Node.js `>= 22.5.0` (`node:sqlite` built-in), so `@wikiwiz/vscode` runs
 * `@wikiwiz/runtime` directly in-process with zero overhead.
 *
 * Older Code-OSS hosts on the declared `engines.vscode: "^1.90.0"` floor (VS Code 1.90–1.99,
 * older Windsurf / AWS Kiro / Cursor builds) embed Node 20 without `node:sqlite`. On those hosts,
 * this module discovers a local Node.js `>= 22.5.0` executable (checking `wikiwiz.nodePath`,
 * `WIKIWIZ_NODE_BIN`, `PATH`, and common Homebrew / nvm / fnm / volta / mise / DSH paths so macOS
 * GUI launches with a stripped `PATH` still work) and proxies all 20 locked `WikiWizRpcMethod`
 * methods over stdin/stdout to `dist/extension.cjs --wikiwiz-rpc-worker`.
 *
 * If no Node.js `>= 22.5.0` binary exists anywhere on the machine, activation still succeeds and
 * every RPC returns a calm, typed `UNIMPLEMENTED` error pointing the user to install Node.js 22.5+
 * or configure `wikiwiz.nodePath`.
 */

import { execFileSync, spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import {
  MIN_NODE_SQLITE_VERSION,
  NODE_DOWNLOAD_URL,
  NODE_SQLITE_PROBE_SCRIPT,
  isNodeSqliteAvailable,
  isSupportedNodeSqliteVersion,
} from "@wikiwiz/core";
import {
  WIKIWIZ_RPC_METHODS,
  WikiWizHostError,
  createNoopLlmAdapter,
  createWikiWizAiSettingsStore,
  unimplemented,
} from "@wikiwiz/runtime";
import type {
  AiHandoffActionParams,
  AiHandoffDispatcher,
  BuiltLlmPrompt,
  DiscoveredOpenFolderCandidate,
  HostSecretStorageAdapter,
  SessionGuardrailCoverageStore,
  WikiWizAiModelSelection,
  WikiWizHostService,
  WikiWizHostServiceHandle,
  WikiWizLlmAdapter,
  WikiWizRpcMethod,
  WorkspacePickFolderParams,
} from "@wikiwiz/runtime";

import {
  VSCODE_RPC_WORKER_CAN_INSTALL_EXT_FLAG,
  VSCODE_RPC_WORKER_EXTENSION_MODE_FLAG,
  VSCODE_RPC_WORKER_FLAG,
  VSCODE_RPC_WORKER_HANDOFF_FLAG,
  VSCODE_RPC_WORKER_HOST_BRIDGE_FLAG,
  VSCODE_RPC_WORKER_HOST_LABEL_FLAG,
  VSCODE_RPC_WORKER_HOST_LLM_AVAILABLE_FLAG,
  VSCODE_RPC_WORKER_HOST_LLM_FLAG,
  VSCODE_RPC_WORKER_NATIVE_PICKER_FLAG,
  VSCODE_RPC_WORKER_SECRETS_FLAG,
} from "./rpc-worker.js";
import type { RpcWorkerResponseFrame } from "./rpc-worker.js";

/** Minimum Node.js `(major, minor)` required to run `node:sqlite` sidecars with FTS5. */
export const MIN_SUPPORTED_NODE_MAJOR = 22;
export const MIN_SUPPORTED_NODE_MINOR = 16;

const NODE_VERSION_PROBE_TIMEOUT_MS = 2_500;
const MAX_STDERR_BUFFER_BYTES = 4_096;
const DEFAULT_SHUTDOWN_GRACE_MS = 3_000;

export interface ParsedNodeVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly raw: string;
}

export interface ResolvedNodeBinary {
  readonly binaryPath: string;
  readonly version: string;
}

export interface ResolveCompatibleNodeOptions {
  /** Explicit override from `wikiwiz.nodePath` setting or tests. */
  readonly explicitNodePath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  /** Disables `PATH` and well-known-directory probing (used by offline negative tests). */
  readonly disablePathDiscovery?: boolean;
  /** Injectable version probe for deterministic unit tests. */
  readonly probeVersion?: (binaryPath: string) => string | null;
}

export interface CreateStdioHostServiceProxyOptions {
  readonly nodeBin: string;
  readonly workerScriptPath: string;
  readonly defaultWorkspacePath: string;
  readonly additionalWorkspacePaths?: readonly string[];
  readonly workspaceRegistryPath?: string;
  readonly llm?: WikiWizLlmAdapter;
  readonly env?: NodeJS.ProcessEnv;
  readonly secretStorage?: HostSecretStorageAdapter;
  readonly openFolders?: () =>
    | readonly DiscoveredOpenFolderCandidate[]
    | Promise<readonly DiscoveredOpenFolderCandidate[]>;
  readonly pickFolder?: (
    params: WorkspacePickFolderParams,
    signal?: AbortSignal,
  ) => Promise<string | null> | string | null;
  readonly supportsNativePicker?: boolean;
  readonly hostLabel?: string;
  readonly dispatchHandoff?: AiHandoffDispatcher;
  readonly extensionMode?: number;
  readonly vscodeCanInstallExtension?: boolean | (() => boolean | Promise<boolean>);
  readonly shutdownGraceMs?: number;
}

/** Parses a Node.js version string (`"v22.16.0"`, `"24.21.0"`). */
export function parseNodeVersion(raw: string): ParsedNodeVersion | null {
  const match = /^\s*v?(\d+)\.(\d+)(?:\.(\d+))?/u.exec(raw);
  if (match === null) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] ?? 0);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return { major, minor, patch, raw: `${major}.${minor}.${patch}` };
}

/** Returns `true` when `raw` represents Node.js `>= 22.16.0`. */
export function isSupportedNodeVersion(raw: string): boolean {
  return isSupportedNodeSqliteVersion(raw);
}

function compareSemverDesc(a: string, b: string): number {
  const parsedA = parseNodeVersion(a);
  const parsedB = parseNodeVersion(b);
  if (parsedA === null && parsedB === null) {
    return b.localeCompare(a);
  }
  if (parsedA === null) {
    return 1;
  }
  if (parsedB === null) {
    return -1;
  }
  if (parsedB.major !== parsedA.major) {
    return parsedB.major - parsedA.major;
  }
  if (parsedB.minor !== parsedA.minor) {
    return parsedB.minor - parsedA.minor;
  }
  return parsedB.patch - parsedA.patch;
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile();
  } catch {
    return false;
  }
}

function listVersionedSubdirBinaries(baseDir: string, relativeTail: readonly string[]): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(baseDir);
  } catch {
    return [];
  }
  entries.sort(compareSemverDesc);
  const found: string[] = [];
  for (const entry of entries) {
    const candidate = path.join(baseDir, entry, ...relativeTail);
    if (isExecutableFile(candidate)) {
      found.push(candidate);
    }
  }
  return found;
}

/**
 * Collects candidate Node.js binary paths in priority order without executing them yet.
 */
export function collectCandidateNodeBinaries(
  options: Pick<
    ResolveCompatibleNodeOptions,
    "explicitNodePath" | "env" | "homeDir" | "platform" | "disablePathDiscovery"
  > = {},
): readonly string[] {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const exeName = platform === "win32" ? "node.exe" : "node";

  const rawCandidates: string[] = [];
  const addCandidate = (candidate: string | undefined): void => {
    if (typeof candidate !== "string") {
      return;
    }
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      return;
    }
    const expanded =
      trimmed.startsWith("~/") || trimmed === "~"
        ? path.join(home, trimmed.slice(2))
        : trimmed;
    rawCandidates.push(expanded);
  };

  addCandidate(options.explicitNodePath);
  addCandidate(env.WIKIWIZ_NODE_BIN);

  if (options.disablePathDiscovery !== true) {
    // Only consider `process.execPath` when running inside genuine standalone Node.js (never an
    // Electron host helper binary, which either lacks `node:sqlite` or needs `ELECTRON_RUN_AS_NODE`).
    if (typeof process.versions.electron !== "string" && process.execPath.length > 0) {
      addCandidate(process.execPath);
    }

    const pathEnv = env.PATH ?? env.Path ?? "";
    const pathSep = platform === "win32" ? ";" : ":";
    for (const dir of pathEnv.split(pathSep)) {
      if (dir.trim().length > 0) {
        addCandidate(path.join(dir.trim(), exeName));
      }
    }

    if (platform === "win32") {
      addCandidate("C:\\Program Files\\nodejs\\node.exe");
      if (typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA.length > 0) {
        addCandidate(path.join(env.LOCALAPPDATA, "Programs", "nodejs", "node.exe"));
      }
      if (typeof env.NVM_SYMLINK === "string" && env.NVM_SYMLINK.length > 0) {
        addCandidate(path.join(env.NVM_SYMLINK, "node.exe"));
      }
    } else {
      addCandidate("/opt/homebrew/bin/node");
      addCandidate("/usr/local/bin/node");
      addCandidate("/usr/bin/node");
      addCandidate(path.join(home, ".volta", "bin", "node"));
      addCandidate(path.join(home, ".asdf", "shims", "node"));
      addCandidate(path.join(home, ".mise", "shims", "node"));
      addCandidate(path.join(home, ".local", "share", "mise", "shims", "node"));

      // Version managers and bundled runtimes (highest semver first).
      for (const candidate of listVersionedSubdirBinaries(
        path.join(home, ".nvm", "versions", "node"),
        ["bin", "node"],
      )) {
        addCandidate(candidate);
      }
      for (const candidate of listVersionedSubdirBinaries(
        path.join(home, ".fnm", "node-versions"),
        ["installation", "bin", "node"],
      )) {
        addCandidate(candidate);
      }
      for (const candidate of listVersionedSubdirBinaries(
        path.join(home, ".local", "share", "fnm", "node-versions"),
        ["installation", "bin", "node"],
      )) {
        addCandidate(candidate);
      }
      for (const candidate of listVersionedSubdirBinaries(
        path.join(home, "Library", "Application Support", "fnm", "node-versions"),
        ["installation", "bin", "node"],
      )) {
        addCandidate(candidate);
      }
      for (const candidate of listVersionedSubdirBinaries(
        path.join(home, ".dsh", "dsh-runtimes"),
        ["dependencies", "node", "bin", "node"],
      )) {
        addCandidate(candidate);
      }
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const candidate of rawCandidates) {
    if (!isExecutableFile(candidate)) {
      continue;
    }
    let key = candidate;
    try {
      key = fs.realpathSync(candidate);
    } catch {
      // Keep original candidate path if realpath fails.
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(candidate);
  }
  return deduped;
}

/**
 * Probes `<binaryPath>` synchronously (with a strict timeout) and returns its parsed version only
 * when it provides both `node:sqlite` and SQLite FTS5 support.
 */
export function probeNodeBinaryVersion(binaryPath: string): string | null {
  if (
    typeof process.versions.electron !== "string" &&
    binaryPath === process.execPath &&
    typeof process.versions.node === "string"
  ) {
    return isNodeSqliteAvailable() ? process.versions.node : null;
  }
  try {
    const raw = execFileSync(binaryPath, ["-e", NODE_SQLITE_PROBE_SCRIPT], {
      encoding: "utf8",
      timeout: NODE_VERSION_PROBE_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const payload = JSON.parse(raw) as { readonly version?: unknown; readonly ok?: unknown };
    if (payload.ok !== true || typeof payload.version !== "string") {
      return null;
    }
    const parsed = parseNodeVersion(payload.version);
    return parsed?.raw ?? null;
  } catch {
    return null;
  }
}

/**
 * Finds the highest-priority local Node.js executable meeting the `>= 22.5.0` requirement.
 */
export function resolveCompatibleNodeBinary(
  options: ResolveCompatibleNodeOptions = {},
): ResolvedNodeBinary | null {
  const probe = options.probeVersion ?? probeNodeBinaryVersion;
  const candidates = collectCandidateNodeBinaries(options);
  for (const candidate of candidates) {
    const version = probe(candidate);
    if (version !== null && isSupportedNodeVersion(version)) {
      return { binaryPath: candidate, version };
    }
  }
  return null;
}

function createAbortError(): Error {
  const error = new Error("WikiWiz RPC request aborted by caller.");
  error.name = "AbortError";
  return error;
}

function createNoopCoverageStore(): SessionGuardrailCoverageStore {
  return {
    readCoverage: () => null,
    writeCoverage: () => undefined,
    close: () => undefined,
  };
}

/** Builds an actionable message when neither in-process `node:sqlite` + FTS5 nor Node `>= 22.16.0` exists. */
export function buildNodeSqliteUnavailableMessage(configuredNodePath?: string): string {
  const hint =
    typeof configuredNodePath === "string" && configuredNodePath.trim().length > 0
      ? ` Configured wikiwiz.nodePath ("${configuredNodePath.trim()}") was not a usable Node.js >= ${MIN_NODE_SQLITE_VERSION} executable with FTS5.`
      : "";
  return (
    `WikiWiz requires Node.js >= ${MIN_NODE_SQLITE_VERSION} (with built-in node:sqlite and FTS5), ` +
    `which is not available in this editor's embedded Electron runtime (${process.versions.node ?? "unknown"}) ` +
    `and was not found on your system.${hint} ` +
    `Download Node.js ${MIN_NODE_SQLITE_VERSION}+ at ${NODE_DOWNLOAD_URL} ` +
    `(or set the "wikiwiz.nodePath" setting / WIKIWIZ_NODE_BIN) and reload the window.`
  );
}

/**
 * Calm fallback `WikiWizHostServiceHandle` used when neither in-process `node:sqlite` nor a local
 * Node.js `>= 22.5.0` executable is available. Keeps activation crash-free and answers every RPC
 * with a typed `UNIMPLEMENTED` error.
 */
export function createUnavailableHostServiceHandle(
  reason: string,
  llm: WikiWizLlmAdapter = createNoopLlmAdapter(),
): WikiWizHostServiceHandle {
  const handlers: Record<string, () => Promise<never>> = {};
  for (const method of WIKIWIZ_RPC_METHODS) {
    handlers[method] = async () => {
      throw unimplemented(reason, {
        code: "ERR_NODE_SQLITE_UNAVAILABLE",
        minNodeVersion: MIN_NODE_SQLITE_VERSION,
      });
    };
  }
  return {
    service: handlers as unknown as WikiWizHostService,
    compilePack: () => null,
    readTripwireCatalog: () => null,
    llm,
    aiSettings: createWikiWizAiSettingsStore({ llm }),
    sessionCoverageStore: createNoopCoverageStore(),
    close(): void {
      // Nothing to release.
    },
  };
}

interface PendingRpcCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly cleanupAbort?: () => void;
}

/**
 * Creates a `WikiWizHostServiceHandle` whose 46 locked RPC methods are served by a lazily-spawned
 * Node.js `>= 22.5.0` worker process running `dist/extension.cjs --wikiwiz-rpc-worker`.
 */
export function createStdioHostServiceProxy(
  options: CreateStdioHostServiceProxyOptions,
): WikiWizHostServiceHandle {
  const llm = options.llm ?? createNoopLlmAdapter();
  const pending = new Map<string, PendingRpcCall>();
  let child: ChildProcessWithoutNullStreams | null = null;
  let startingWorker: Promise<ChildProcessWithoutNullStreams> | null = null;
  let closed = false;
  let nextId = 1;
  let stderrTail = "";
  let shutdownAckHandler: (() => void) | null = null;

  const appendStderr = (chunk: string): void => {
    stderrTail += chunk;
    if (stderrTail.length > MAX_STDERR_BUFFER_BYTES) {
      stderrTail = stderrTail.slice(stderrTail.length - MAX_STDERR_BUFFER_BYTES);
    }
  };

  const failAllPending = (error: Error): void => {
    for (const [id, entry] of [...pending.entries()]) {
      pending.delete(id);
      entry.cleanupAbort?.();
      entry.reject(error);
    }
  };

  const handleHostCallback = async (
    targetChild: ChildProcessWithoutNullStreams,
    hostReqId: string,
    op: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    const reply = (payload: Record<string, unknown>): void => {
      try {
        if (!targetChild.stdin.destroyed && !targetChild.stdin.writableEnded) {
          targetChild.stdin.write(`${JSON.stringify({ hostResId: hostReqId, ...payload })}\n`);
        }
      } catch {
        // Worker exited before reply could be sent.
      }
    };
    try {
      if (op === "secrets.get") {
        const key = typeof args["key"] === "string" ? args["key"] : "";
        const val = options.secretStorage ? await options.secretStorage.get(key) : undefined;
        reply({ ok: true, result: val ?? null });
        return;
      }
      if (op === "secrets.store") {
        const key = typeof args["key"] === "string" ? args["key"] : "";
        const value = typeof args["value"] === "string" ? args["value"] : "";
        if (options.secretStorage) {
          await options.secretStorage.store(key, value);
        }
        reply({ ok: true, result: null });
        return;
      }
      if (op === "secrets.delete") {
        const key = typeof args["key"] === "string" ? args["key"] : "";
        if (options.secretStorage) {
          await options.secretStorage.delete(key);
        }
        reply({ ok: true, result: null });
        return;
      }
      if (op === "workspace.openFolders") {
        const folders = options.openFolders ? await options.openFolders() : [];
        reply({ ok: true, result: folders });
        return;
      }
      if (op === "workspace.pickFolder") {
        const params =
          typeof args["params"] === "object" && args["params"] !== null
            ? (args["params"] as WorkspacePickFolderParams)
            : {};
        const picked = options.pickFolder ? await options.pickFolder(params) : null;
        reply({ ok: true, result: picked });
        return;
      }
      if (op === "llm.isAvailable") {
        reply({ ok: true, result: options.llm ? options.llm.isAvailable() : false });
        return;
      }
      if (op === "llm.resolveRoute") {
        const preferred =
          typeof args["preferred"] === "object" && args["preferred"] !== null
            ? (args["preferred"] as WikiWizAiModelSelection)
            : undefined;
        const route = options.llm ? await options.llm.resolveRoute(preferred) : null;
        reply({ ok: true, result: route });
        return;
      }
      if (op === "llm.complete") {
        const prompt = args["prompt"] as BuiltLlmPrompt;
        const route =
          typeof args["route"] === "object" && args["route"] !== null
            ? (args["route"] as WikiWizAiModelSelection)
            : undefined;
        const text = options.llm
          ? await options.llm.complete(prompt, route !== undefined ? { route } : {})
          : null;
        reply({ ok: true, result: text });
        return;
      }
      if (op === "llm.listModels") {
        const models =
          options.llm && typeof options.llm.listModels === "function"
            ? await options.llm.listModels()
            : [];
        reply({ ok: true, result: models });
        return;
      }
      if (op === "ai.dispatchHandoff") {
        const input = args["input"] as
          | (AiHandoffActionParams & { readonly copyablePrompt: string })
          | undefined;
        const result =
          options.dispatchHandoff && input
            ? await options.dispatchHandoff(input)
            : null;
        reply({ ok: true, result });
        return;
      }
      reply({ ok: false, error: `Unsupported host callback op: ${op}` });
    } catch (error) {
      reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleWorkerFrame = (line: string, sourceChild?: ChildProcessWithoutNullStreams): void => {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const rawRecord = parsed as Record<string, unknown>;
    if (rawRecord["shutdownAck"] === true) {
      shutdownAckHandler?.();
      return;
    }
    if (
      typeof rawRecord["hostReqId"] === "string" &&
      typeof rawRecord["op"] === "string" &&
      sourceChild !== undefined
    ) {
      const args =
        typeof rawRecord["args"] === "object" && rawRecord["args"] !== null
          ? (rawRecord["args"] as Readonly<Record<string, unknown>>)
          : {};
      void handleHostCallback(sourceChild, rawRecord["hostReqId"], rawRecord["op"], args);
      return;
    }
    const frame = parsed as Partial<RpcWorkerResponseFrame>;
    if (typeof frame.id !== "string") {
      return;
    }
    const entry = pending.get(frame.id);
    if (entry === undefined) {
      return;
    }
    pending.delete(frame.id);
    entry.cleanupAbort?.();

    if (frame.ok === true) {
      entry.resolve(frame.result);
      return;
    }
    const errPayload = (frame as { error?: { code?: string; message?: string; details?: Readonly<Record<string, unknown>>; aborted?: boolean } }).error;
    if (errPayload?.aborted === true) {
      entry.reject(createAbortError());
      return;
    }
    entry.reject(
      new WikiWizHostError(
        (errPayload?.code as WikiWizHostError["code"]) ?? "INTERNAL_ERROR",
        errPayload?.message ?? "WikiWiz RPC worker returned an error.",
        errPayload?.details,
      ),
    );
  };

  const resolveCanInstallExtension = async (): Promise<boolean> => {
    if (typeof options.vscodeCanInstallExtension === "function") {
      try {
        return (await options.vscodeCanInstallExtension()) === true;
      } catch {
        return false;
      }
    }
    return options.vscodeCanInstallExtension === true;
  };

  const ensureWorker = async (): Promise<ChildProcessWithoutNullStreams> => {
    if (closed) {
      throw new WikiWizHostError("INTERNAL_ERROR", "WikiWiz RPC worker has been closed.");
    }
    if (child !== null && child.exitCode === null && !child.killed) {
      return child;
    }
    if (startingWorker !== null) {
      return startingWorker;
    }

    const startPromise = (async (): Promise<ChildProcessWithoutNullStreams> => {
      const canInstallExtension = await resolveCanInstallExtension();
      if (closed) {
        throw new WikiWizHostError("INTERNAL_ERROR", "WikiWiz RPC worker has been closed.");
      }
      if (child !== null && child.exitCode === null && !child.killed) {
        return child;
      }

      stderrTail = "";
      const workerArgs: string[] = [
        "--disable-warning=ExperimentalWarning",
        options.workerScriptPath,
        VSCODE_RPC_WORKER_FLAG,
        "--workspace",
        options.defaultWorkspacePath,
      ];
      for (const additional of options.additionalWorkspacePaths ?? []) {
        workerArgs.push("--additional", additional);
      }
      if (options.workspaceRegistryPath !== undefined) {
        workerArgs.push("--workspace-registry", options.workspaceRegistryPath);
      }
      if (
        options.secretStorage !== undefined ||
        options.openFolders !== undefined ||
        options.pickFolder !== undefined ||
        options.llm !== undefined ||
        options.dispatchHandoff !== undefined
      ) {
        workerArgs.push(VSCODE_RPC_WORKER_HOST_BRIDGE_FLAG);
      }
      if (options.secretStorage !== undefined) {
        workerArgs.push(VSCODE_RPC_WORKER_SECRETS_FLAG);
      }
      if (options.supportsNativePicker === true) {
        workerArgs.push(VSCODE_RPC_WORKER_NATIVE_PICKER_FLAG);
      }
      if (options.hostLabel !== undefined && options.hostLabel.trim().length > 0) {
        workerArgs.push(VSCODE_RPC_WORKER_HOST_LABEL_FLAG, options.hostLabel.trim());
      }
      if (options.llm !== undefined) {
        workerArgs.push(VSCODE_RPC_WORKER_HOST_LLM_FLAG);
        if (options.llm.isAvailable()) {
          workerArgs.push(VSCODE_RPC_WORKER_HOST_LLM_AVAILABLE_FLAG);
        }
      }
      if (options.dispatchHandoff !== undefined) {
        workerArgs.push(VSCODE_RPC_WORKER_HANDOFF_FLAG);
      }
      if (options.extensionMode !== undefined && Number.isInteger(options.extensionMode)) {
        workerArgs.push(VSCODE_RPC_WORKER_EXTENSION_MODE_FLAG, String(options.extensionMode));
      }
      if (canInstallExtension) {
        workerArgs.push(VSCODE_RPC_WORKER_CAN_INSTALL_EXT_FLAG);
      }

      const spawned = spawn(options.nodeBin, workerArgs, {
        env: options.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      child = spawned;

      const rl = createInterface({
        input: spawned.stdout,
        crlfDelay: Infinity,
      });
      rl.on("line", (line) => handleWorkerFrame(line, spawned));

      spawned.stderr.setEncoding("utf8");
      spawned.stderr.on("data", (chunk: string) => {
        appendStderr(chunk);
      });

      spawned.on("error", (error) => {
        if (child === spawned) {
          child = null;
        }
        rl.close();
        failAllPending(
          new WikiWizHostError(
            "INTERNAL_ERROR",
            `Failed to start WikiWiz Node.js worker (${options.nodeBin}): ${error.message}`,
          ),
        );
      });

      spawned.on("exit", (code, signal) => {
        if (child === spawned) {
          child = null;
        }
        rl.close();
        if (pending.size > 0) {
          const detail = stderrTail.trim();
          failAllPending(
            new WikiWizHostError(
              "INTERNAL_ERROR",
              `WikiWiz Node.js worker exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"}).` +
                (detail.length > 0 ? ` ${detail}` : ""),
            ),
          );
        }
      });

      return spawned;
    })();

    startingWorker = startPromise;
    try {
      return await startPromise;
    } finally {
      if (startingWorker === startPromise) {
        startingWorker = null;
      }
    }
  };

  const invokeMethod = async (
    method: WikiWizRpcMethod,
    params: unknown,
    context?: { readonly signal?: AbortSignal },
  ): Promise<unknown> => {
    const signal = context?.signal;
    if (signal?.aborted === true) {
      throw createAbortError();
    }
    const activeChild = await ensureWorker();
    if (Boolean(signal?.aborted)) {
      throw createAbortError();
    }

    const id = String(nextId);
    nextId += 1;

    return new Promise<unknown>((resolve, reject) => {
      let cleanupAbort: (() => void) | undefined;
      if (context?.signal !== undefined) {
        const signal = context.signal;
        const onAbort = (): void => {
          if (!pending.has(id)) {
            return;
          }
          pending.delete(id);
          try {
            if (!activeChild.stdin.destroyed && !activeChild.stdin.writableEnded) {
              activeChild.stdin.write(`${JSON.stringify({ cancelId: id })}\n`);
            }
          } catch {
            // Best-effort cancellation frame.
          }
          reject(createAbortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      pending.set(id, { resolve, reject, cleanupAbort });

      try {
        activeChild.stdin.write(
          `${JSON.stringify({ id, method, params: params === undefined ? {} : params })}\n`,
        );
      } catch (error) {
        pending.delete(id);
        cleanupAbort?.();
        reject(
          new WikiWizHostError(
            "INTERNAL_ERROR",
            `Failed to write RPC request "${method}" to WikiWiz Node.js worker: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        );
      }
    });
  };

  const serviceRecord: Record<string, unknown> = {};
  for (const method of WIKIWIZ_RPC_METHODS) {
    serviceRecord[method] = (
      params: unknown,
      context?: { readonly signal?: AbortSignal },
    ): Promise<unknown> => invokeMethod(method, params, context);
  }

  return {
    service: serviceRecord as unknown as WikiWizHostService,
    compilePack: () => null,
    readTripwireCatalog: () => null,
    llm,
    aiSettings: createWikiWizAiSettingsStore({ llm }),
    sessionCoverageStore: createNoopCoverageStore(),
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      failAllPending(createAbortError());
      const active = child;
      child = null;
      if (active === null) {
        return;
      }
      const destroyStreams = (): void => {
        try {
          active.stdout.destroy();
          active.stderr.destroy();
        } catch {
          // Streams already closed.
        }
      };
      if (active.exitCode !== null || active.killed) {
        destroyStreams();
        return;
      }

      let settled = false;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const finishShutdown = (forceKill: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (graceTimer !== undefined) {
          clearTimeout(graceTimer);
          graceTimer = undefined;
        }
        shutdownAckHandler = null;
        active.removeListener("exit", onExit);
        active.removeListener("close", onExit);
        if (forceKill) {
          try {
            if (active.exitCode === null && !active.killed) {
              active.kill();
            }
          } catch {
            // Process may have already exited.
          }
        }
        destroyStreams();
      };
      const onExit = (): void => {
        finishShutdown(false);
      };
      shutdownAckHandler = () => {
        finishShutdown(false);
      };
      active.once("exit", onExit);
      active.once("close", onExit);

      const graceMs = Math.max(0, options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS);
      graceTimer = setTimeout(() => {
        finishShutdown(true);
      }, graceMs);
      if (typeof graceTimer === "object" && graceTimer !== null && "unref" in graceTimer) {
        (graceTimer as { unref(): void }).unref();
      }

      try {
        if (!active.stdin.destroyed && !active.stdin.writableEnded) {
          active.stdin.end(`${JSON.stringify({ shutdown: true })}\n`);
        } else {
          finishShutdown(true);
        }
      } catch {
        finishShutdown(true);
      }
    },
  };
}
