/**
 * Code-OSS Extension Host Glue (`D013`, `WOS-91`).
 *
 * `activate()` is deliberately thin: it resolves the ordinary editor's workspace folders, hands them
 * to the host-neutral `@wikiwiz/runtime` service (`WOS-87`), and wires two Webview surfaces onto it.
 * Nothing here re-implements WikiWiz — this file is the Code-OSS transport:
 *
 * ```
 * Activity Bar WebviewView (compact)  ─┐
 *                                      ├─ ww:rpc-request  -> hostService[method](params) -> ww:rpc-response
 * Editor WebviewPanel (full viewport) ─┘        (retainContextWhenHidden: true)
 * ```
 *
 * Host neutrality (`D012`): the workspace root comes from `vscode.workspace.workspaceFolders` only —
 * never `$DSH_HOME`, never a DSH profile convention. Multi-root editors pass their sibling folders as
 * `additionalWorkspacePaths`, which is exactly the seam `workspace.status` already exposes.
 *
 * The `vscode` namespace is a value import on purpose: this module never enters the Webview bundle.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as vscode from "vscode";

import { NODE_DOWNLOAD_URL, isNodeSqliteAvailable } from "@wikiwiz/core";
import {
  APP_COPY_TEXT_MAX_CHARS,
  UPDATE_APPLY_METHOD,
  checkForUpdates,
  createHostAgentCliAdapter,
  createRpcErrorEnvelope,
  createRpcSuccessEnvelope,
  createWikiWizHostService,
  detectAvailableHostAgentCli,
  isAbortError,
  isWikiWizRpcMethod,
  resolveCurrentWikiWizVersion,
  resolveVaultLocation,
  scrubSecretsFromText,
  toRpcError,
} from "@wikiwiz/runtime";
import type {
  DiscoveredOpenFolderCandidate,
  HostSecretStorageAdapter,
  ResolveStorageHomeOptions,
  UpdateApplyParams,
  UpdateApplyResult,
  WikiWizHostService,
  WikiWizHostServiceHandle,
  WikiWizLlmAdapter,
  WikiWizRpcMethod,
  WikiWizRpcMethodMap,
  WikiWizRpcResponse,
  WorkspacePickFolderParams,
} from "@wikiwiz/runtime";
import type {
  WikiWebColorScheme,
  WikiWizCanvasMode,
  WikiWizSpineTarget,
} from "@wikiwiz/ui/contracts";

import {
  WIKIWIZ_VSCODE_ALL_COMMAND_IDS,
  WIKIWIZ_VSCODE_COMMAND_IDS,
  WIKIWIZ_VSCODE_EXTENSION_ID,
  WIKIWIZ_VSCODE_PANEL_VIEW_TYPE,
  WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID,
  WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE,
  isWikiWizWebviewEnvelope,
} from "./contracts.js";
import type {
  WikiWizExtensionToWebviewMessage,
  WikiWizVscodeCommandId,
  WikiWizVscodeSecretStorageBridge,
  WikiWizVscodeWorkspaceFoldersChangedMessage,
  WikiWizWebviewSurface,
} from "./contracts.js";
import { createVscodeLmAdapter } from "./llm.js";
import type { VscodeLmAdapter } from "./llm.js";
import {
  buildNodeSqliteUnavailableMessage,
  createStdioHostServiceProxy,
  createUnavailableHostServiceHandle,
  resolveCompatibleNodeBinary,
} from "./rpc-bridge.js";
import { createWebviewNonce, renderWebviewHtml } from "./webview-html.js";

/** Extension-relative path of the compiled self-contained Webview bundle. */
export const WIKIWIZ_WEBVIEW_SCRIPT_PATH = ["dist", "webview.js"] as const;

/** Extension-relative path of the bundled extension + self-hosted stdio RPC worker (`WOS-95`). */
export const WIKIWIZ_EXTENSION_BUNDLE_PATH = ["dist", "extension.cjs"] as const;

/** Extension-relative path of the Activity Bar icon (also packaged into the `.vsix`). */
export const WIKIWIZ_EXTENSION_ICON_PATH = "icon.svg";

/** Title of the full-viewport editor tab. */
export const WIKIWIZ_PANEL_TITLE = "WikiWiz";

/** Extension -> Webview notification fired when `.wikiwiz/staging.sqlite` changes (Sprint 17). */
export const WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE = "ww:inbox-changed" as const;

export interface WikiWizInboxChangedMessage {
  readonly type: typeof WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE;
  readonly workspacePath?: string;
}

const DEFAULT_STAGING_WATCH_DEBOUNCE_MS = 300;

function isStagingDatabaseFilename(filename: string | Buffer | null | undefined): boolean {
  if (filename === null || filename === undefined) {
    return true;
  }
  const base = path.basename(String(filename));
  return (
    base === "staging.sqlite" ||
    base === "staging.sqlite-wal" ||
    base === "staging.sqlite-shm" ||
    base === "staging.sqlite-journal"
  );
}

function createSingleVaultStagingWatcher(
  vaultRoot: string,
  onChange: () => void,
  debounceMs = DEFAULT_STAGING_WATCH_DEBOUNCE_MS,
): vscode.Disposable {
  const resolvedRoot = path.resolve(vaultRoot);
  const wikiwizDir = path.join(resolvedRoot, ".wikiwiz");
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirWatcher: fs.FSWatcher | null = null;
  let rootWatcher: fs.FSWatcher | null = null;

  const schedule = (): void => {
    if (disposed) {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (!disposed) {
        onChange();
      }
    }, debounceMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref(): void }).unref();
    }
  };

  const closeWatcher = (target: fs.FSWatcher | null): void => {
    if (target === null) {
      return;
    }
    try {
      target.close();
    } catch {
      // Closing an already-closed or detached watcher must never throw.
    }
  };

  const attachDirWatcher = (): boolean => {
    if (disposed || dirWatcher !== null) {
      return dirWatcher !== null;
    }
    try {
      if (!fs.existsSync(wikiwizDir)) {
        return false;
      }
      const next = fs.watch(wikiwizDir, { persistent: false }, (_event, filename) => {
        if (isStagingDatabaseFilename(filename)) {
          schedule();
        }
      });
      next.on?.("error", () => {
        if (dirWatcher === next) {
          dirWatcher = null;
        }
        closeWatcher(next);
      });
      dirWatcher = next;
      closeWatcher(rootWatcher);
      rootWatcher = null;
      return true;
    } catch {
      return false;
    }
  };

  if (!attachDirWatcher()) {
    try {
      if (fs.existsSync(resolvedRoot)) {
        const nextRoot = fs.watch(resolvedRoot, { persistent: false }, (_event, filename) => {
          const base = filename !== null && filename !== undefined ? path.basename(String(filename)) : "";
          if (base === "" || base === ".wikiwiz") {
            if (attachDirWatcher()) {
              schedule();
            }
          }
        });
        nextRoot.on?.("error", () => {
          if (rootWatcher === nextRoot) {
            rootWatcher = null;
          }
          closeWatcher(nextRoot);
        });
        rootWatcher = nextRoot;
      }
    } catch {
      // Uninitialized or non-watchable workspace roots simply skip live push.
    }
  }

  return {
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      closeWatcher(dirWatcher);
      dirWatcher = null;
      closeWatcher(rootWatcher);
      rootWatcher = null;
    },
  };
}

function canonicalVaultWatchKey(vaultRoot: string): string {
  try {
    return fs.realpathSync(vaultRoot);
  } catch {
    return path.resolve(vaultRoot);
  }
}

/**
 * Watches `.wikiwiz/staging.sqlite` (and `-wal`/`-shm`/`-journal`) for every open workspace root,
 * resolving both `in-repo` and `managed-separate` vault directories via `resolveVaultLocation`.
 * Deduplicates watchers when multiple workspace roots share a single vault directory and never
 * throws when `.wikiwiz/` or a vault root is missing.
 */
export function createStagingDbWatcher(
  workspaceRoots: string | readonly string[] | null,
  onChange: (workspacePath?: string) => void,
  debounceMs = DEFAULT_STAGING_WATCH_DEBOUNCE_MS,
  storageOptions?: ResolveStorageHomeOptions,
): vscode.Disposable {
  const rawList =
    workspaceRoots === null
      ? []
      : typeof workspaceRoots === "string"
        ? [workspaceRoots]
        : [...workspaceRoots];
  const seenVaultKeys = new Set<string>();
  const watchers: vscode.Disposable[] = [];

  for (const rawRoot of rawList) {
    if (typeof rawRoot !== "string" || rawRoot.trim().length === 0) {
      continue;
    }
    const trimmedRoot = rawRoot.trim();
    let vaultRoot = path.resolve(trimmedRoot);
    try {
      vaultRoot = resolveVaultLocation(trimmedRoot, storageOptions).vaultRoot;
    } catch {
      // Fall back to watching the workspace root directly if vault resolution fails.
    }
    const vaultKey = canonicalVaultWatchKey(vaultRoot);
    if (seenVaultKeys.has(vaultKey)) {
      continue;
    }
    seenVaultKeys.add(vaultKey);
    watchers.push(
      createSingleVaultStagingWatcher(vaultRoot, () => onChange(trimmedRoot), debounceMs),
    );
  }

  if (watchers.length === 0) {
    return { dispose: () => undefined };
  }
  return {
    dispose(): void {
      for (const watcher of watchers) {
        watcher.dispose();
      }
    },
  };
}

/** The resolved workspace shape handed to `createWikiWizHostService` (`D012`). */
export interface WikiWizWorkspaceRoots {
  readonly primary: string;
  readonly additional: readonly string[];
}

/** Where a newly opened surface should land (`wikiwiz.openInbox` / `.search` / `.runSweeper`). */
export type WikiWizFocusIntent =
  | { readonly kind: "workspace" }
  | { readonly kind: "inbox" }
  | { readonly kind: "search" }
  | {
      readonly kind: "target";
      readonly target: WikiWizSpineTarget;
      readonly canvasMode?: WikiWizCanvasMode;
    };

/** Active backend transport chosen for `@wikiwiz/runtime` (`WOS-95`). */
export type WikiWizHostBackendMode = "dormant" | "in-process" | "stdio-worker" | "unavailable";

/** Options mostly used by the offline test suite to pin seams. */
export interface ActivateWikiWizExtensionOptions {
  /** Overrides `vscode.workspace.workspaceFolders` discovery. */
  readonly workspaceRoots?: WikiWizWorkspaceRoots | null;
  /** Overrides the `vscode.lm` adapter (a fake table, or `createNoopLlmAdapter()`). */
  readonly llm?: VscodeLmAdapter;
  /** Optional Plane A host-agent CLI adapter override (defaults to local `claude`/`codex` CLI detection). */
  readonly hostAgentAdapter?: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined);
  /** Skips the activation-time `vscode.lm` probe so activation stays synchronous-ish in tests. */
  readonly skipLlmProbe?: boolean;
  /** Forces the external Node.js `>= 22.5.0` stdio worker fallback path even when `node:sqlite` is present. */
  readonly forceStdioFallback?: boolean;
  /** Overrides the Node.js executable probed for the stdio RPC worker (`WOS-95`). */
  readonly nodeBin?: string;
  /** Disables `PATH` and well-known Node.js directory discovery in tests. */
  readonly disableNodePathDiscovery?: boolean;
  /** Overrides the script passed to the Node.js stdio worker (defaults to `dist/extension.cjs`). */
  readonly workerScriptPath?: string;
  /** Optional `$WIKIWIZ_HOME/registry.json` override for isolated offline tests. */
  readonly workspaceRegistryPath?: string;
  /** Optional `HostSecretStorageAdapter` override (defaults to `context.secrets`). */
  readonly secretStorage?: HostSecretStorageAdapter;
  /** Optional unified-backup vault matcher for `workspace.discoverOpenFolders` & `onboarding.preview`. */
  readonly matchedBackupSlugResolver?: (folderPath: string) => string | null;
}

/** The object `activate()` returns to the editor (and to tests). */
export interface WikiWizExtensionRuntime {
  readonly workspaceRoot: string | null;
  readonly additionalWorkspacePaths: readonly string[];
  readonly hostService: WikiWizHostServiceHandle | null;
  readonly hostBackendMode: WikiWizHostBackendMode;
  readonly llm: VscodeLmAdapter;
  /** The Activity Bar `WebviewViewProvider` registered for `wikiwiz.sidebarView`. */
  readonly sidebarProvider: vscode.WebviewViewProvider;
  /** Opens (or reveals) the editor `WebviewPanel`; returns `null` before any workspace is open. */
  openPanel(intent?: WikiWizFocusIntent): vscode.WebviewPanel | null;
  /** Runs the registered command by id (the same path a keybinding takes). */
  runCommand(commandId: WikiWizVscodeCommandId): Promise<void>;
  /** Normalized color scheme currently bridged into every Webview. */
  colorScheme(): WikiWebColorScheme;
  dispose(): void;
}

const DOWNLOAD_NODE_ACTION = "Download Node.js";
const OPEN_SETTINGS_ACTION = "Open Settings";

function showNodeUnavailableWarning(message: string): void {
  void Promise.resolve(
    vscode.window.showWarningMessage(message, DOWNLOAD_NODE_ACTION, OPEN_SETTINGS_ACTION),
  ).then(
    (selection) => {
      if (selection === DOWNLOAD_NODE_ACTION) {
        void vscode.env.openExternal(vscode.Uri.parse(NODE_DOWNLOAD_URL));
      } else if (selection === OPEN_SETTINGS_ACTION) {
        void vscode.commands.executeCommand("workbench.action.openSettings", "wikiwiz.nodePath");
      }
    },
    () => undefined,
  );
}

/** `true` when `url` is an absolute `http(s)` URL safe to hand to `vscode.env.openExternal`. */
export function isSafeExternalUrl(url: string): boolean {
  if (typeof url !== "string" || url.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Dispatches one `ww:rpc-request` onto the host service and always resolves an envelope.
 *
 * Mirrors the locked DSH route (`packages/dsh-plugin/src/host/rpc.ts`): the per-method generic is
 * erased at the wire boundary, so the envelope is bound to the `WikiWizRpcMethod` union, and every
 * thrown value is normalized through `toRpcError` instead of leaking a stack trace into the Webview.
 */
export async function dispatchWebviewRpcRequest(
  service: WikiWizHostService,
  request: unknown,
  signal?: AbortSignal,
): Promise<WikiWizRpcResponse> {
  const candidate = (typeof request === "object" && request !== null ? request : {}) as {
    readonly id?: unknown;
    readonly method?: unknown;
    readonly params?: unknown;
  };
  const requestId =
    typeof candidate.id === "string" && candidate.id.length > 0 ? candidate.id : null;
  if (requestId === null) {
    return createRpcErrorEnvelope(
      null,
      "BAD_REQUEST",
      "WikiWiz RPC request must include a non-empty string id.",
    );
  }
  const method = typeof candidate.method === "string" ? candidate.method : "";
  if (method.length === 0) {
    return createRpcErrorEnvelope(requestId, "BAD_REQUEST", "WikiWiz RPC request must include a string method.");
  }
  if (!isWikiWizRpcMethod(method)) {
    return createRpcErrorEnvelope(requestId, "UNKNOWN_METHOD", `Unknown WikiWiz RPC method: ${method}`);
  }
  const params = candidate.params === undefined ? {} : candidate.params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return createRpcErrorEnvelope(
      requestId,
      "VALIDATION_ERROR",
      "WikiWiz RPC request `params` must be a JSON object.",
    );
  }

  const handler = service[method as WikiWizRpcMethod] as (
    params: WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
    context: { readonly signal?: AbortSignal },
  ) =>
    | WikiWizRpcMethodMap[WikiWizRpcMethod]["result"]
    | Promise<WikiWizRpcMethodMap[WikiWizRpcMethod]["result"]>;

  const maybeSecret =
    method === "ai.saveApiKey" &&
    typeof (params as { readonly apiKey?: unknown }).apiKey === "string"
      ? (params as { readonly apiKey: string }).apiKey
      : null;

  try {
    const result = await handler(
      params as WikiWizRpcMethodMap[WikiWizRpcMethod]["params"],
      signal === undefined ? {} : { signal },
    );
    return createRpcSuccessEnvelope<WikiWizRpcMethod>(requestId, result);
  } catch (error) {
    const normalized = toRpcError(error);
    const safeMessage =
      maybeSecret !== null
        ? scrubSecretsFromText(normalized.payload.message, [maybeSecret])
        : normalized.payload.message;
    if (isAbortError(error) || normalized.aborted) {
      return createRpcErrorEnvelope(requestId, normalized.payload.code, safeMessage, {
        aborted: true,
      });
    }
    return createRpcErrorEnvelope(
      requestId,
      normalized.payload.code,
      safeMessage,
      normalized.payload.details,
    );
  }
}

/**
 * Reads the ordinary editor workspace roots (`D012`): the first folder is primary, the rest are
 * `additionalWorkspacePaths`. Returns `null` when the window has no folder open.
 */
export function resolveWorkspaceRoots(): WikiWizWorkspaceRoots | null {
  const folders = vscode.workspace.workspaceFolders;
  if (!Array.isArray(folders) || folders.length === 0) {
    return null;
  }
  const paths: string[] = [];
  for (const folder of folders) {
    const fsPath = folder?.uri?.fsPath;
    if (typeof fsPath === "string" && fsPath.length > 0 && !paths.includes(fsPath)) {
      paths.push(fsPath);
    }
  }
  const primary = paths[0];
  if (primary === undefined) {
    return null;
  }
  return { primary, additional: paths.slice(1) };
}

function resolveColorScheme(): WikiWebColorScheme {
  const theme = vscode.window.activeColorTheme;
  if (theme === undefined || theme === null) {
    return "dark";
  }
  if (theme.kind === vscode.ColorThemeKind.Light) {
    return "light";
  }
  if (
    theme.kind === vscode.ColorThemeKind.HighContrast ||
    theme.kind === vscode.ColorThemeKind.HighContrastLight
  ) {
    return "high-contrast";
  }
  return "dark";
}

/** Posts one envelope, swallowing a rejection from an already-disposed Webview. */
function postToWebview(
  webview: vscode.Webview,
  message:
    | WikiWizExtensionToWebviewMessage
    | WikiWizVscodeWorkspaceFoldersChangedMessage
    | WikiWizInboxChangedMessage,
): void {
  try {
    const pending = webview.postMessage(message);
    if (pending !== undefined && typeof pending.then === "function") {
      void pending.then(
        () => undefined,
        () => undefined,
      );
    }
  } catch {
    // A disposed Webview is not an RPC failure; the surface is gone, so the envelope is dropped.
  }
}

function toWebviewFocusMessage(intent: WikiWizFocusIntent): WikiWizExtensionToWebviewMessage | null {
  if (intent.kind === "inbox") {
    // Inbox review lives in the System flow canvas (`D005`), so a one-click open lands there.
    return { type: "ww:focus-target", target: { kind: "catchup" }, canvasMode: "flow" };
  }
  if (intent.kind === "search") {
    return {
      type: "ww:focus-target",
      target: { kind: "primer" },
      openSearch: true,
    };
  }
  if (intent.kind === "target") {
    return {
      type: "ww:focus-target",
      target: intent.target,
      ...(intent.canvasMode !== undefined ? { canvasMode: intent.canvasMode } : {}),
    };
  }
  return null;
}

function readConfiguredNodePath(): string | undefined {
  try {
    const config = vscode.workspace.getConfiguration?.("wikiwiz");
    const configured = config?.get<string>("nodePath");
    if (typeof configured === "string" && configured.trim().length > 0) {
      return configured.trim();
    }
  } catch {
    // Older/minimal hosts without workspace configuration simply rely on env/PATH discovery.
  }
  return undefined;
}

function resolveWorkerScriptPath(
  context: vscode.ExtensionContext,
  override?: string,
): string | null {
  if (typeof override === "string" && override.trim().length > 0) {
    return fs.existsSync(override) ? override : null;
  }
  const fromExtensionPath =
    typeof context.extensionPath === "string" && context.extensionPath.length > 0
      ? path.join(
          context.extensionPath,
          WIKIWIZ_EXTENSION_BUNDLE_PATH[0],
          WIKIWIZ_EXTENSION_BUNDLE_PATH[1],
        )
      : null;
  if (fromExtensionPath !== null && fs.existsSync(fromExtensionPath)) {
    return fromExtensionPath;
  }
  try {
    const selfPath = fileURLToPath(import.meta.url);
    if (selfPath.endsWith(".cjs") && fs.existsSync(selfPath)) {
      return selfPath;
    }
  } catch {
    // Ignore non-file URLs.
  }
  return null;
}

function createVscodeSecretStorageAdapter(
  context: vscode.ExtensionContext,
  override?: HostSecretStorageAdapter,
): HostSecretStorageAdapter | undefined {
  if (override !== undefined) {
    return override;
  }
  const secrets = (
    context as unknown as { readonly secrets?: WikiWizVscodeSecretStorageBridge }
  ).secrets;
  if (
    secrets === undefined ||
    typeof secrets.get !== "function" ||
    typeof secrets.store !== "function" ||
    typeof secrets.delete !== "function"
  ) {
    return undefined;
  }
  return {
    async get(key: string): Promise<string | undefined> {
      return await secrets.get(key);
    },
    async store(key: string, value: string): Promise<void> {
      await secrets.store(key, value);
    },
    async delete(key: string): Promise<void> {
      await secrets.delete(key);
    },
  };
}

type VscodeShowOpenDialogFn = (options: {
  readonly canSelectFolders?: boolean;
  readonly canSelectFiles?: boolean;
  readonly canSelectMany?: boolean;
  readonly title?: string;
  readonly openLabel?: string;
  readonly defaultUri?: vscode.Uri;
}) => PromiseLike<readonly vscode.Uri[] | undefined>;

function resolveShowOpenDialog(): VscodeShowOpenDialogFn | undefined {
  const fn = (
    vscode.window as unknown as {
      readonly showOpenDialog?: VscodeShowOpenDialogFn;
    }
  ).showOpenDialog;
  return typeof fn === "function" ? fn : undefined;
}

function resolveZeroProjectDefaultWorkspacePath(context: vscode.ExtensionContext): string {
  const storagePath = context.globalStorageUri?.fsPath;
  const welcomePath =
    typeof storagePath === "string" && storagePath.trim().length > 0
      ? path.join(storagePath, "welcome-root")
      : path.join(os.tmpdir(), "wikiwiz-vscode-welcome");
  try {
    fs.mkdirSync(welcomePath, { recursive: true });
  } catch {
    // Best-effort: mocked or read-only storage paths may reject directory creation.
  }
  return welcomePath;
}

function isVscodeDevelopmentMode(context: vscode.ExtensionContext): boolean {
  const mode = context.extensionMode as number | undefined;
  const devMode = vscode.ExtensionMode?.Development as number | undefined;
  return mode === (devMode ?? 2) || mode === 2;
}

async function probeVscodeCanInstallExtension(): Promise<boolean> {
  if (typeof vscode.commands?.getCommands !== "function") {
    return false;
  }
  try {
    const commands = await vscode.commands.getCommands(true);
    return Array.isArray(commands) && commands.includes("workbench.extensions.installExtension");
  } catch {
    return false;
  }
}

async function executeVscodeSelfUpdate(
  context: vscode.ExtensionContext,
  params: UpdateApplyParams | undefined,
): Promise<UpdateApplyResult> {
  const previousVersion = resolveCurrentWikiWizVersion();
  const targetVersion =
    typeof params?.targetVersion === "string" && params.targetVersion.trim().length > 0
      ? params.targetVersion.trim()
      : null;

  if (isVscodeDevelopmentMode(context)) {
    return {
      applied: false,
      previousVersion,
      installedVersion: null,
      installProvenance: "source-checkout",
      restartRequired: false,
      canReloadHost: false,
      restartHint: null,
      manualFallbackCommand: null,
      error: "Installed from local source.",
    };
  }

  const canInstall = await probeVscodeCanInstallExtension();
  if (!canInstall) {
    return {
      applied: false,
      previousVersion,
      installedVersion: null,
      installProvenance: "vscode",
      restartRequired: false,
      canReloadHost: false,
      restartHint: null,
      manualFallbackCommand: null,
      error: "Open Extensions to update.",
    };
  }

  try {
    await vscode.commands.executeCommand(
      "workbench.extensions.installExtension",
      WIKIWIZ_VSCODE_EXTENSION_ID,
    );
    return {
      applied: true,
      previousVersion,
      installedVersion: targetVersion,
      installProvenance: "vscode",
      restartRequired: true,
      canReloadHost: true,
      restartHint: "Reload window to apply.",
      manualFallbackCommand: null,
      error: null,
    };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message.trim() : "";
    const concise =
      rawMessage.length > 0
        ? rawMessage.length > 160
          ? `${rawMessage.slice(0, 157)}...`
          : rawMessage
        : "Extension update failed.";
    return {
      applied: false,
      previousVersion,
      installedVersion: null,
      installProvenance: "vscode",
      restartRequired: false,
      canReloadHost: false,
      restartHint: null,
      manualFallbackCommand: null,
      error: concise,
    };
  }
}

function openExtensionHostService(
  roots: WikiWizWorkspaceRoots | null,
  context: vscode.ExtensionContext,
  llm: VscodeLmAdapter,
  options: ActivateWikiWizExtensionOptions,
  hostHooks: {
    readonly secretStorage?: HostSecretStorageAdapter;
    readonly getAdditionalWorkspacePaths: () => readonly string[];
    readonly openFolders: () => readonly DiscoveredOpenFolderCandidate[];
    readonly pickFolder?: (
      params: WorkspacePickFolderParams,
    ) => Promise<string | null>;
    readonly supportsNativePicker: boolean;
    readonly resolveVscodeCanInstallExtension: () => Promise<boolean>;
  },
): {
  readonly handle: WikiWizHostServiceHandle | null;
  readonly mode: WikiWizHostBackendMode;
  readonly unavailableWarning?: string;
} {
  const defaultWorkspacePath =
    roots !== null ? roots.primary : resolveZeroProjectDefaultWorkspacePath(context);
  const additionalWorkspacePaths = roots !== null ? hostHooks.getAdditionalWorkspacePaths : [];
  const hostLabel = vscode.env.appName || "VS Code";

  const dispatchHandoff = async (
    input: Parameters<
      NonNullable<Parameters<typeof createWikiWizHostService>[0]["dispatchHandoff"]>
    >[0],
  ): Promise<
    Awaited<
      ReturnType<
        NonNullable<Parameters<typeof createWikiWizHostService>[0]["dispatchHandoff"]>
      >
    >
  > => {
    try {
      await vscode.commands.executeCommand("workbench.action.chat.open", {
        query: input.copyablePrompt,
      });
      return {
        dispatched: true,
        plane: "coding-agent-handoff",
        mode: "chat-message",
        message: "Opened chat with starter-pack instructions.",
        copyablePrompt: input.copyablePrompt,
      };
    } catch {
      return null;
    }
  };

  if (options.forceStdioFallback !== true && isNodeSqliteAvailable()) {
    const hostAgentAdapter: WikiWizLlmAdapter | (() => WikiWizLlmAdapter | undefined) =
      options.hostAgentAdapter ??
      (() => {
        const spec = detectAvailableHostAgentCli({ env: process.env, includeStandardGuiBins: true });
        if (spec === null) {
          return undefined;
        }
        return createHostAgentCliAdapter({
          spec,
          env: process.env,
          cwd: defaultWorkspacePath,
        });
      });

    const isolatedHomeDir =
      options.workspaceRegistryPath !== undefined
        ? path.dirname(path.resolve(options.workspaceRegistryPath))
        : undefined;
    const baseHandle = createWikiWizHostService({
      defaultWorkspacePath,
      additionalWorkspacePaths,
      ...(options.workspaceRegistryPath !== undefined
        ? { workspaceRegistryPath: options.workspaceRegistryPath }
        : {}),
      llm,
      hostLlm: llm,
      hostAgentAdapter,
      harness: "vscode",
      host: () => ({
        hostId: "vscode",
        hostLabel,
        hostBuiltinAvailable: llm.isAvailable(),
        supportsCodingAgentHandoff: true,
      }),
      dispatchHandoff,
      ...(hostHooks.secretStorage !== undefined
        ? { secretStorage: hostHooks.secretStorage }
        : {}),
      openFolders: hostHooks.openFolders,
      supportsNativePicker: hostHooks.supportsNativePicker,
      ...(hostHooks.pickFolder !== undefined ? { pickFolder: hostHooks.pickFolder } : {}),
      ...(options.matchedBackupSlugResolver !== undefined
        ? { matchedBackupSlugResolver: options.matchedBackupSlugResolver }
        : {}),
      copyText: async (text: string): Promise<boolean> => {
        if (typeof vscode.env?.clipboard?.writeText !== "function") {
          return false;
        }
        try {
          await vscode.env.clipboard.writeText(text);
          return true;
        } catch {
          return false;
        }
      },
      updateCheck: {
        defaultHostChannel: "vscode",
        ...(context.extensionMode !== undefined ? { extensionMode: context.extensionMode } : {}),
        applyUpdate: (params) => executeVscodeSelfUpdate(context, params),
      },
      autoSweep: { enabled: true },
    });
    const service: WikiWizHostService = {
      ...baseHandle.service,
      "app.checkUpdate": async (params, rpcContext) => {
        const vscodeCanInstallExtension = await hostHooks.resolveVscodeCanInstallExtension();
        return checkForUpdates({
          ...(isolatedHomeDir !== undefined ? { homeDir: isolatedHomeDir } : {}),
          ...(params?.force !== undefined ? { force: params.force } : {}),
          hostChannel: params?.hostChannel ?? "vscode",
          ...(context.extensionMode !== undefined ? { extensionMode: context.extensionMode } : {}),
          vscodeCanInstallExtension,
          ...(rpcContext?.signal !== undefined ? { signal: rpcContext.signal } : {}),
        });
      },
    };
    return {
      handle: {
        ...baseHandle,
        service,
      },
      mode: roots === null ? "dormant" : "in-process",
    };
  }

  const explicitNodePath = options.nodeBin ?? readConfiguredNodePath();
  const resolvedNode = resolveCompatibleNodeBinary({
    ...(explicitNodePath !== undefined ? { explicitNodePath } : {}),
    ...(options.disableNodePathDiscovery === true ? { disablePathDiscovery: true } : {}),
  });
  const workerScriptPath = resolveWorkerScriptPath(context, options.workerScriptPath);

  if (resolvedNode !== null && workerScriptPath !== null) {
    return {
      handle: createStdioHostServiceProxy({
        nodeBin: resolvedNode.binaryPath,
        workerScriptPath,
        defaultWorkspacePath,
        additionalWorkspacePaths: roots?.additional ?? [],
        ...(options.workspaceRegistryPath !== undefined
          ? { workspaceRegistryPath: options.workspaceRegistryPath }
          : {}),
        llm,
        hostLabel,
        dispatchHandoff,
        ...(hostHooks.secretStorage !== undefined
          ? { secretStorage: hostHooks.secretStorage }
          : {}),
        openFolders: hostHooks.openFolders,
        ...(hostHooks.pickFolder !== undefined ? { pickFolder: hostHooks.pickFolder } : {}),
        supportsNativePicker: hostHooks.supportsNativePicker,
        ...(context.extensionMode !== undefined ? { extensionMode: context.extensionMode } : {}),
        vscodeCanInstallExtension: hostHooks.resolveVscodeCanInstallExtension,
      }),
      mode: "stdio-worker",
    };
  }

  const reason = buildNodeSqliteUnavailableMessage(explicitNodePath);
  return {
    handle: createUnavailableHostServiceHandle(reason, llm),
    mode: "unavailable",
    unavailableWarning: reason,
  };
}

/**
 * Registers every `wikiwiz.*` command, the Activity Bar provider, and the theme listener, and
 * returns the runtime handle the editor keeps for the lifetime of the window.
 *
 * With no folder open the extension stays dormant: commands still register (so a palette invocation
 * answers calmly instead of erroring) and `openPanel()` returns `null`.
 */
export function activate(
  context: vscode.ExtensionContext,
  options: ActivateWikiWizExtensionOptions = {},
): WikiWizExtensionRuntime {
  const llm = options.llm ?? createVscodeLmAdapter();
  const abort = new AbortController();
  const disposables: vscode.Disposable[] = [];
  const liveWebviews = new Map<vscode.Webview, WikiWizWebviewSurface>();
  const pendingFocus = new Map<vscode.Webview, WikiWizExtensionToWebviewMessage>();
  /** Webviews whose document has sent `ww:ready`; intent posts before that would be dropped. */
  const readyWebviews = new WeakSet<vscode.Webview>();

  let panel: vscode.WebviewPanel | null = null;
  let roots: WikiWizWorkspaceRoots | null =
    options.workspaceRoots !== undefined ? options.workspaceRoots : resolveWorkspaceRoots();
  let unavailableWarned = false;

  const secretStorage = createVscodeSecretStorageAdapter(context, options.secretStorage);
  const showOpenDialog = resolveShowOpenDialog();
  const supportsNativePicker = showOpenDialog !== undefined;
  const pickFolder =
    showOpenDialog !== undefined
      ? async (params: WorkspacePickFolderParams): Promise<string | null> => {
          const selected = await showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            ...(typeof params?.title === "string" && params.title.trim().length > 0
              ? { title: params.title.trim() }
              : {}),
            ...(typeof params?.openLabel === "string" && params.openLabel.trim().length > 0
              ? { openLabel: params.openLabel.trim() }
              : {}),
            ...(typeof params?.defaultPath === "string" && params.defaultPath.trim().length > 0
              ? { defaultUri: vscode.Uri.file(params.defaultPath.trim()) }
              : {}),
          });
          const first = Array.isArray(selected) ? selected[0] : undefined;
          return typeof first?.fsPath === "string" && first.fsPath.length > 0
            ? first.fsPath
            : null;
        }
      : undefined;

  const discoverLiveOpenFolders = (): readonly DiscoveredOpenFolderCandidate[] => {
    const currentRoots = resolveWorkspaceRoots() ?? roots;
    if (currentRoots === null) {
      return [];
    }
    return [currentRoots.primary, ...currentRoots.additional].map((folderPath) => ({
      folderPath,
      source: "vscode" as const,
    }));
  };

  const vscodeCanInstallProbe = probeVscodeCanInstallExtension().catch(() => false);

  const hostHooks = {
    ...(secretStorage !== undefined ? { secretStorage } : {}),
    getAdditionalWorkspacePaths: () => roots?.additional ?? [],
    openFolders: discoverLiveOpenFolders,
    ...(pickFolder !== undefined ? { pickFolder } : {}),
    supportsNativePicker,
    resolveVscodeCanInstallExtension: () => vscodeCanInstallProbe,
  };

  const initialBackend = openExtensionHostService(roots, context, llm, options, hostHooks);
  let hostService: WikiWizHostServiceHandle | null = initialBackend.handle;
  let hostBackendMode: WikiWizHostBackendMode = initialBackend.mode;
  if (initialBackend.unavailableWarning !== undefined && !unavailableWarned) {
    unavailableWarned = true;
    showNodeUnavailableWarning(initialBackend.unavailableWarning);
  }

  const extensionIconUri = (): vscode.Uri =>
    vscode.Uri.joinPath(context.extensionUri, WIKIWIZ_EXTENSION_ICON_PATH);

  const webviewScriptUri = (webview: vscode.Webview): vscode.Uri =>
    vscode.Uri.joinPath(
      context.extensionUri,
      WIKIWIZ_WEBVIEW_SCRIPT_PATH[0],
      WIKIWIZ_WEBVIEW_SCRIPT_PATH[1],
    );

  const renderInto = (webview: vscode.Webview, surface: WikiWizWebviewSurface): void => {
    webview.options = {
      enableScripts: true,
      enableCommandUris: false,
      enableForms: false,
      localResourceRoots: [context.extensionUri],
    };
    webview.html = renderWebviewHtml({
      cspSource: webview.cspSource,
      nonce: createWebviewNonce(),
      scriptUri: webview.asWebviewUri(webviewScriptUri(webview)).toString(),
      colorScheme: resolveColorScheme(),
      surface,
      locale: vscode.env.language,
      title: surface === "sidebar" ? WIKIWIZ_PANEL_TITLE : `${WIKIWIZ_PANEL_TITLE} Workspace`,
    });
  };

  const openPanel = (intent: WikiWizFocusIntent = { kind: "workspace" }): vscode.WebviewPanel | null => {
    const focus = toWebviewFocusMessage(intent);
    if (panel !== null) {
      panel.reveal(panel.viewColumn ?? vscode.ViewColumn.Active, false);
      if (focus !== null) {
        if (readyWebviews.has(panel.webview)) {
          postToWebview(panel.webview, focus);
        } else {
          // The document is still booting: hold the intent for the `ww:ready` handshake.
          pendingFocus.set(panel.webview, focus);
        }
      }
      return panel;
    }

    const created = vscode.window.createWebviewPanel(
      WIKIWIZ_VSCODE_PANEL_VIEW_TYPE,
      WIKIWIZ_PANEL_TITLE,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        enableForms: false,
        enableCommandUris: false,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri],
      },
    );
    created.iconPath = extensionIconUri();
    liveWebviews.set(created.webview, "editor-panel");
    if (focus !== null) {
      pendingFocus.set(created.webview, focus);
    }
    renderInto(created.webview, "editor-panel");
    created.webview.onDidReceiveMessage((message) => {
      void handleMessage(created.webview, "editor-panel", message);
    });
    if (typeof created.onDidChangeViewState === "function") {
      let wasPanelVisible = created.visible === true;
      created.onDidChangeViewState((event) => {
        const nextVisible = event?.webviewPanel?.visible === true;
        if (nextVisible && !wasPanelVisible) {
          postToWebview(created.webview, { type: "ww:visibility-changed", visible: true });
        }
        wasPanelVisible = nextVisible;
      });
    }
    created.onDidDispose(() => {
      liveWebviews.delete(created.webview);
      pendingFocus.delete(created.webview);
      readyWebviews.delete(created.webview);
      if (panel === created) {
        panel = null;
      }
    });
    panel = created;
    return created;
  };

  const sidebarProvider: vscode.WebviewViewProvider = {
    resolveWebviewView(view) {
      liveWebviews.set(view.webview, "sidebar");
      renderInto(view.webview, "sidebar");
      view.webview.onDidReceiveMessage((message) => {
        void handleMessage(view.webview, "sidebar", message);
      });
      if (typeof view.onDidChangeVisibility === "function") {
        let wasViewVisible = view.visible === true;
        view.onDidChangeVisibility(() => {
          const nextVisible = view.visible === true;
          if (nextVisible && !wasViewVisible) {
            postToWebview(view.webview, { type: "ww:visibility-changed", visible: true });
          }
          wasViewVisible = nextVisible;
        });
      }
      view.onDidDispose(() => {
        liveWebviews.delete(view.webview);
        pendingFocus.delete(view.webview);
        readyWebviews.delete(view.webview);
      });
    },
  };

  const handleMessage = async (
    webview: vscode.Webview,
    surface: WikiWizWebviewSurface,
    message: unknown,
  ): Promise<void> => {
    if (!isWikiWizWebviewEnvelope(message)) {
      return;
    }
    if (message.type === "ww:ready") {
      readyWebviews.add(webview);
      // A fresh document has no reading position yet: replay the intent that opened it, then the
      // current theme, so a sidebar opened by `wikiwiz.openInbox` lands on Inbox instead of Home.
      const pending = pendingFocus.get(webview);
      if (pending !== undefined) {
        postToWebview(webview, pending);
        pendingFocus.delete(webview);
      }
      postToWebview(webview, {
        type: "ww:theme-sync",
        colorScheme: resolveColorScheme(),
        vscodeThemeKind: vscode.window.activeColorTheme?.kind,
      });
      return;
    }
    if (message.type === "ww:rpc-request") {
      // Handle `update.apply` directly inside the extension host for BOTH in-process and stdio-worker modes.
      if (message.request.method === UPDATE_APPLY_METHOD) {
        const result = await executeVscodeSelfUpdate(
          context,
          message.request.params as UpdateApplyParams | undefined,
        );
        postToWebview(webview, {
          type: "ww:rpc-response",
          response: createRpcSuccessEnvelope(message.request.id, result),
        });
        return;
      }
      const response =
        hostService === null
          ? createRpcErrorEnvelope(
              message.request.id,
              "NOT_FOUND",
              "WikiWiz is not initialized: open a folder in this window first.",
            )
          : await dispatchWebviewRpcRequest(hostService.service, message.request, abort.signal);
      postToWebview(webview, { type: "ww:rpc-response", response });
      return;
    }
    if (message.type === "ww:reload-window") {
      try {
        await vscode.commands.executeCommand("workbench.action.reloadWindow");
      } catch {
        // Host without reloadWindow command degrades quietly.
      }
      return;
    }
    if (message.type === "ww:open-extensions") {
      try {
        const query =
          typeof message.query === "string" && message.query.trim().length > 0
            ? message.query.trim()
            : `@id:${WIKIWIZ_VSCODE_EXTENSION_ID}`;
        await vscode.commands.executeCommand("workbench.extensions.search", query);
      } catch {
        // Host without extensions search command degrades quietly.
      }
      return;
    }
    if (message.type === "ww:copy-text") {
      const requestId = typeof message.requestId === "string" ? message.requestId : "";
      const text = typeof message.text === "string" ? message.text : "";
      let copied = false;
      if (
        text.length > 0 &&
        text.length <= APP_COPY_TEXT_MAX_CHARS &&
        typeof vscode.env?.clipboard?.writeText === "function"
      ) {
        try {
          await vscode.env.clipboard.writeText(text);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (requestId.length > 0) {
        postToWebview(webview, {
          type: "ww:copy-text-result",
          requestId,
          copied,
        });
      }
      return;
    }
    if (message.type === "ww:open-external") {
      // The compact sidebar's "Expand in Editor Tab" action is meaningless (and would be a no-op
      // reveal) from inside the full-viewport panel itself.
      if (message.expandToPanel === true && surface === "sidebar") {
        openPanel(
          message.focusTarget === undefined
            ? { kind: "workspace" }
            : { kind: "target", target: message.focusTarget },
        );
      }
      if (isSafeExternalUrl(message.url)) {
        try {
          await vscode.env.openExternal(vscode.Uri.parse(message.url.trim()));
        } catch {
          // A host that refuses to open a browser must not break the surrounding interaction.
        }
      }
    }
  };

  const runSweeper = async (): Promise<void> => {
    if (hostService === null) {
      await vscode.window.showInformationMessage(
        "WikiWiz: open a folder before running the sweeper.",
      );
      return;
    }
    openPanel({ kind: "target", target: { kind: "catchup" }, canvasMode: "flow" });
    try {
      const report = await hostService.service["metabolism.runNow"](
        { workspacePath: roots?.primary },
        { signal: abort.signal },
      );
      await vscode.window.showInformationMessage(`WikiWiz sweeper: ${report.statusLine}`);
    } catch (error) {
      const normalized = toRpcError(error);
      await vscode.window.showErrorMessage(
        `WikiWiz sweeper failed: ${normalized.payload.message}`,
      );
    }
  };

  const commandHandlers: Record<WikiWizVscodeCommandId, () => void | Promise<void>> = {
    [WIKIWIZ_VSCODE_COMMAND_IDS.openWorkspace]: () => {
      openPanel({ kind: "workspace" });
    },
    [WIKIWIZ_VSCODE_COMMAND_IDS.openInbox]: () => {
      openPanel({ kind: "inbox" });
    },
    [WIKIWIZ_VSCODE_COMMAND_IDS.search]: () => {
      openPanel({ kind: "search" });
    },
    [WIKIWIZ_VSCODE_COMMAND_IDS.runSweeper]: () => runSweeper(),
  };

  for (const commandId of WIKIWIZ_VSCODE_ALL_COMMAND_IDS) {
    disposables.push(
      vscode.commands.registerCommand(commandId, async () => {
        await commandHandlers[commandId]();
      }),
    );
  }

  disposables.push(
    vscode.window.registerWebviewViewProvider(WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID, sidebarProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  disposables.push(
    vscode.window.onDidChangeActiveColorTheme(() => {
      const colorScheme = resolveColorScheme();
      for (const [webview] of liveWebviews) {
        postToWebview(webview, {
          type: "ww:theme-sync",
          colorScheme,
          vscodeThemeKind: vscode.window.activeColorTheme?.kind,
        });
      }
    }),
  );

  if (options.skipLlmProbe !== true) {
    // Warm the synchronous `isAvailable()` cache so the first RPC already synthesizes with the
    // editor's model instead of degrading to passages-only for one call, and keep it honest when the
    // user signs into Copilot (or it unloads) mid-session: a stale cache would silently pin every
    // synthesis to the deterministic fallback until the window reloads.
    void llm.refresh().catch(() => 0);
    try {
      disposables.push(
        vscode.lm.onDidChangeChatModels(() => {
          void llm.refresh().catch(() => 0);
        }),
      );
    } catch {
      // A host that ships without the Language Model API simply keeps the single activation probe.
    }
  }

  const watcherStorageOptions: ResolveStorageHomeOptions | undefined =
    options.workspaceRegistryPath !== undefined
      ? { registryPath: options.workspaceRegistryPath }
      : undefined;
  const broadcastInboxChanged = (changedWorkspacePath?: string): void => {
    if (liveWebviews.size === 0) {
      return;
    }
    const workspacePath = changedWorkspacePath ?? roots?.primary;
    const payload: WikiWizInboxChangedMessage = {
      type: WIKIWIZ_INBOX_CHANGED_MESSAGE_TYPE,
      ...(workspacePath !== undefined ? { workspacePath } : {}),
    };
    for (const [webview] of liveWebviews) {
      postToWebview(webview, payload);
    }
  };
  let inboxWatcher: vscode.Disposable = createStagingDbWatcher(
    roots !== null ? [roots.primary, ...roots.additional] : null,
    broadcastInboxChanged,
    DEFAULT_STAGING_WATCH_DEBOUNCE_MS,
    watcherStorageOptions,
  );

  const reconfigureWorkspaceRoots = (nextRoots: WikiWizWorkspaceRoots | null): void => {
    const primaryChanged = nextRoots?.primary !== roots?.primary;
    const emptinessChanged = (nextRoots === null) !== (roots === null);
    const prevAdditional = roots?.additional ?? [];
    const nextAdditional = nextRoots?.additional ?? [];
    const additionalChanged =
      prevAdditional.length !== nextAdditional.length ||
      prevAdditional.some((entry, idx) => entry !== nextAdditional[idx]);
    roots = nextRoots;
    if (primaryChanged || emptinessChanged || additionalChanged) {
      inboxWatcher.dispose();
      inboxWatcher = createStagingDbWatcher(
        nextRoots !== null ? [nextRoots.primary, ...nextRoots.additional] : null,
        broadcastInboxChanged,
        DEFAULT_STAGING_WATCH_DEBOUNCE_MS,
        watcherStorageOptions,
      );
    }
    if (primaryChanged || emptinessChanged) {
      hostService?.close();
      const nextBackend = openExtensionHostService(nextRoots, context, llm, options, hostHooks);
      hostService = nextBackend.handle;
      hostBackendMode = nextBackend.mode;
      if (nextBackend.unavailableWarning !== undefined && !unavailableWarned) {
        unavailableWarned = true;
        showNodeUnavailableWarning(nextBackend.unavailableWarning);
      }
      for (const [webview, surface] of liveWebviews) {
        renderInto(webview, surface);
      }
    }
    if (hostService !== null && liveWebviews.size > 0) {
      void Promise.resolve(
        hostService.service["workspace.discoverOpenFolders"](
          { includeInitialized: true },
          { signal: abort.signal },
        ),
      )
        .then((discovered) => {
          for (const [webview] of liveWebviews) {
            postToWebview(webview, {
              type: WIKIWIZ_VSCODE_WORKSPACE_FOLDERS_CHANGED_MESSAGE_TYPE,
              folders: discovered.folders,
            });
          }
        })
        .catch(() => undefined);
    }
  };

  disposables.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      reconfigureWorkspaceRoots(resolveWorkspaceRoots());
    }),
  );

  const onDidSaveTextDocument = (
    vscode.workspace as unknown as {
      readonly onDidSaveTextDocument?: (listener: () => void) => vscode.Disposable;
    }
  ).onDidSaveTextDocument;
  if (typeof onDidSaveTextDocument === "function") {
    disposables.push(
      onDidSaveTextDocument(() => {
        if (roots?.primary !== undefined) {
          hostService?.notifySweepActivity?.(roots.primary);
        }
      }),
    );
  }

  for (const disposable of disposables) {
    context.subscriptions.push(disposable);
  }

  const runtime: WikiWizExtensionRuntime = {
    get workspaceRoot(): string | null {
      return roots?.primary ?? null;
    },
    get additionalWorkspacePaths(): readonly string[] {
      return roots?.additional ?? [];
    },
    get hostService(): WikiWizHostServiceHandle | null {
      return hostService;
    },
    get hostBackendMode(): WikiWizHostBackendMode {
      return hostBackendMode;
    },
    llm,
    sidebarProvider,
    openPanel,
    async runCommand(commandId: WikiWizVscodeCommandId): Promise<void> {
      await commandHandlers[commandId]();
    },
    colorScheme: resolveColorScheme,
    dispose(): void {
      abort.abort();
      inboxWatcher.dispose();
      for (const disposable of disposables) {
        try {
          disposable.dispose();
        } catch {
          // Disposal must never mask the originating failure.
        }
      }
      panel?.dispose();
      panel = null;
      liveWebviews.clear();
      pendingFocus.clear();
      try {
        hostService?.close();
      } catch {
        // Host service teardown is best-effort.
      }
      hostService = null;
    },
  };
  activatedRuntime = runtime;
  return runtime;
}

let activatedRuntime: WikiWizExtensionRuntime | null = null;

/** Code-OSS lifecycle teardown. */
export function deactivate(): void {
  try {
    activatedRuntime?.dispose();
  } finally {
    activatedRuntime = null;
  }
}
