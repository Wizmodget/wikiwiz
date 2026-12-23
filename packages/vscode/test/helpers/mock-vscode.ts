/**
 * Deterministic In-Memory `vscode` Mock for Offline Extension Tests (`WOS-91`).
 *
 * The extension host API does not exist inside `node --test`, so `scripts/test-runtime.mjs` publishes a
 * virtual `vscode` module whose bindings `__install()` repoints at {@link createMockVscode}. That lets
 * the suite drive the *real* `activate()` — real `@wikiwiz/runtime` service, real Webview HTML, real
 * `ww:` envelopes — with no editor, no network, and no fake RPC layer.
 *
 * Everything a Code-OSS host would do is observable here:
 *
 * - `commands.registerCommand` / `executeCommand` (so `wikiwiz.openInbox` is exercised as a command),
 * - `window.createWebviewPanel` + `registerWebviewViewProvider` (both surfaces),
 * - `webview.postMessage` (the `ww:rpc-response` sink, with `request()` awaiting correlation by id),
 * - `webview.onDidReceiveMessage` (firing a real `ww:rpc-request` from the Webview side),
 * - `env.openExternal`, `window.showInformationMessage` / `showErrorMessage`,
 * - `window.activeColorTheme` + `onDidChangeActiveColorTheme` (theme-token bridge),
 * - `lm.selectChatModels` with scripted chat models (streaming and failure modes).
 */

/** One scripted `vscode.LanguageModelChat` used by the `vscode.lm` adapter tests. */
export interface MockChatModelSpec {
  readonly vendor: string;
  readonly family: string;
  readonly name?: string;
  readonly version?: string;
  readonly id?: string;
  /** Text parts streamed in order. */
  readonly chunks?: readonly string[];
  /** Thrown by `sendRequest` before any part is streamed. */
  readonly failWith?: Error;
  /** Number of parts to yield before throwing (mid-stream failure). */
  readonly failAfterChunks?: number;
}

interface MockChatModelRecord {
  readonly spec: MockChatModelSpec;
  readonly requests: Array<{
    readonly messages: readonly unknown[];
    readonly options: unknown;
  }>;
}

class MockLanguageModelTextPart {
  constructor(public value: string) {}
}

class MockLanguageModelChatMessage {
  constructor(
    public role: number,
    public content: unknown[],
    public name?: string,
  ) {}

  static User(content: string, name?: string): MockLanguageModelChatMessage {
    return new MockLanguageModelChatMessage(1, [new MockLanguageModelTextPart(content)], name);
  }

  static Assistant(content: string, name?: string): MockLanguageModelChatMessage {
    return new MockLanguageModelChatMessage(2, [new MockLanguageModelTextPart(content)], name);
  }

  static System(content: string, name?: string): MockLanguageModelChatMessage {
    return new MockLanguageModelChatMessage(3, [new MockLanguageModelTextPart(content)], name);
  }
}

interface MockCancellationToken {
  readonly isCancellationRequested: boolean;
  onCancellationRequested?: () => { dispose(): void };
}

class MockCancellationTokenSource {
  private cancelled = false;
  readonly token: MockCancellationToken;

  constructor() {
    const self = this;
    this.token = {
      get isCancellationRequested(): boolean {
        return self.cancelled;
      },
      onCancellationRequested: () => ({ dispose: () => undefined }),
    };
  }

  cancel(): void {
    this.cancelled = true;
  }

  dispose(): void {
    this.cancelled = false;
  }
}

/**
 * `CancellationTokenSource` whose token observes cancellation, so the adapter's abort path is real.
 */
export function createObservingCancellationTokenSource(): {
  readonly token: { readonly isCancellationRequested: boolean; readonly onCancellationRequested: () => { dispose(): void } };
  cancel(): void;
  dispose(): void;
} {
  let cancelled = false;
  const listeners = new Set<() => void>();
  return {
    get token(): { readonly isCancellationRequested: boolean; readonly onCancellationRequested: () => { dispose(): void } } {
      return {
        get isCancellationRequested(): boolean {
          return cancelled;
        },
        onCancellationRequested: () => {
          const listener = (): void => undefined;
          listeners.add(listener);
          return { dispose: () => listeners.delete(listener) };
        },
      };
    },
    cancel(): void {
      cancelled = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    dispose(): void {
      cancelled = false;
      listeners.clear();
    },
  };
}

function disposable(onDispose: () => void): { dispose(): void } {
  return { dispose: onDispose };
}

/** URI stand-in whose `fsPath` / `toString()` behave like the editor's own `Uri`. */
export class MockUri {
  constructor(
    readonly scheme: string,
    readonly path: string,
    readonly authority = "",
    readonly query = "",
    readonly fragment = "",
  ) {}

  get fsPath(): string {
    return this.scheme === "file" ? this.path : this.path;
  }

  toString(): string {
    const query = this.query.length > 0 ? `?${this.query}` : "";
    const fragment = this.fragment.length > 0 ? `#${this.fragment}` : "";
    return `${this.scheme}://${this.authority}${this.path}${query}${fragment}`;
  }

  static file(filePath: string): MockUri {
    const normalized = filePath.startsWith("/") ? filePath : `/${filePath}`;
    return new MockUri("file", normalized);
  }

  static parse(value: string): MockUri {
    const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/iu.exec(
      value,
    );
    if (match === null) {
      return new MockUri("file", value);
    }
    return new MockUri(match[1] ?? "file", match[3] ?? "", match[2] ?? "", match[4] ?? "", match[5] ?? "");
  }

  static joinPath(base: MockUri, ...segments: string[]): MockUri {
    const joined = [base.path.replace(/\/+$/u, ""), ...segments].join("/");
    return new MockUri(base.scheme, joined, base.authority);
  }
}

type WebviewMessageListener = (message: unknown) => unknown;

/** In-memory `vscode.Webview` with a real message pump and an awaitable response sink. */
export class MockWebview {
  options: Record<string, unknown> = {};
  html = "";
  readonly cspSource = "vscode-webview://mock-resource-authority";
  readonly sent: unknown[] = [];
  private readonly listeners = new Set<WebviewMessageListener>();
  private readonly pending: Array<{
    readonly predicate: (message: unknown) => boolean;
    readonly resolve: (message: unknown) => void;
  }> = [];

  readonly onDidReceiveMessage = (
    listener: WebviewMessageListener,
  ): { dispose(): void } => {
    this.listeners.add(listener);
    return disposable(() => this.listeners.delete(listener));
  };

  async postMessage(message: unknown): Promise<boolean> {
    this.sent.push(message);
    for (const waiter of [...this.pending]) {
      if (waiter.predicate(message)) {
        const index = this.pending.indexOf(waiter);
        if (index >= 0) {
          this.pending.splice(index, 1);
        }
        waiter.resolve(message);
      }
    }
    return true;
  }

  asWebviewUri(uri: MockUri): MockUri {
    return new MockUri("vscode-resource", uri.path, "mock-webview");
  }

  /** Waits for the first (or a future) posted message matching `predicate`. */
  waitFor(
    predicate: (message: unknown) => boolean,
    timeoutMs = 4_000,
  ): Promise<unknown> {
    const seen = this.sent.find((message) => predicate(message));
    if (seen !== undefined) {
      return Promise.resolve(seen);
    }
    return new Promise<unknown>((resolve, reject) => {
      const entry = { predicate, resolve };
      this.pending.push(entry);
      const timer = setTimeout(() => {
        const index = this.pending.indexOf(entry);
        if (index >= 0) {
          this.pending.splice(index, 1);
        }
        reject(new Error("mock webview: timed out waiting for a posted message"));
      }, timeoutMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer) {
        (timer as { unref(): void }).unref();
      }
    });
  }

  /** Fires an inbound message exactly as the Webview script's `postMessage` would. */
  fire(message: unknown): void {
    for (const listener of [...this.listeners]) {
      listener(message);
    }
  }

  /**
   * Sends one `ww:rpc-request` and resolves the matching `ww:rpc-response` envelope.
   *
   * The request id is captured before firing because the host answers asynchronously.
   */
  async request(method: string, params: object = {}): Promise<{ ok: boolean; result?: unknown; error?: { code: string; message: string } }> {
    const id = `ww-test-${this.sent.length + 1}`;
    const responsePromise = this.waitFor((message) => {
      const envelope = message as { type?: unknown; response?: { id?: unknown } };
      return envelope?.type === "ww:rpc-response" && envelope.response?.id === id;
    });
    this.fire({ type: "ww:rpc-request", request: { id, method, params } });
    const envelope = (await responsePromise) as {
      response: { ok: boolean; result?: unknown; error?: { code: string; message: string } };
    };
    return envelope.response;
  }
}

/** In-memory `vscode.WebviewPanel`. */
export class MockWebviewPanel {
  title: string;
  iconPath: unknown;
  readonly webview = new MockWebview();
  readonly options: Record<string, unknown>;
  readonly viewColumn = -1;
  active = true;
  visible = true;
  disposed = false;
  private readonly disposeListeners = new Set<() => void>();

  constructor(
    readonly viewType: string,
    title: string,
    options: Record<string, unknown>,
  ) {
    this.title = title;
    this.options = options;
  }

  readonly onDidDispose = (listener: () => void): { dispose(): void } => {
    this.disposeListeners.add(listener);
    return disposable(() => this.disposeListeners.delete(listener));
  };

  readonly onDidChangeViewState = (): { dispose(): void } => disposable(() => undefined);

  readonly revealed: Array<{ viewColumn: number; preserveFocus: boolean }> = [];

  reveal(viewColumn = -1, preserveFocus = false): void {
    this.revealed.push({ viewColumn, preserveFocus });
  }

  dispose(): void {
    this.disposed = true;
    for (const listener of [...this.disposeListeners]) {
      listener();
    }
  }
}

/** In-memory `vscode.WebviewView` (the Activity Bar sidebar). */
export class MockWebviewView {
  readonly webview = new MockWebview();
  title: string | undefined;
  description: string | undefined;
  visible = true;
  private readonly disposeListeners = new Set<() => void>();

  constructor(readonly viewType: string) {}

  readonly onDidDispose = (listener: () => void): { dispose(): void } => {
    this.disposeListeners.add(listener);
    return disposable(() => this.disposeListeners.delete(listener));
  };

  readonly onDidChangeVisibility = (): { dispose(): void } => disposable(() => undefined);

  show(): void {
    this.visible = true;
  }

  dispose(): void {
    for (const listener of [...this.disposeListeners]) {
      listener();
    }
  }
}

/** The full mock, including every observable side effect the tests assert on. */
export interface MockVscode {
  /** The object handed to the virtual `vscode` module via `__install`. */
  readonly api: Record<string, unknown>;
  readonly registeredCommands: Map<string, (...args: unknown[]) => unknown>;
  readonly webviews: MockWebview[];
  readonly panels: MockWebviewPanel[];
  readonly openedExternalUrls: string[];
  readonly clipboardWrites: string[];
  readonly infoMessages: string[];
  readonly errorMessages: string[];
  readonly chatModels: MockChatModelRecord[];
  readonly selectChatModelCalls: Array<Record<string, unknown> | undefined>;
  panel(): MockWebviewPanel | null;
  sidebarProvider(): unknown;
  openSidebarView(): MockWebviewView;
  setWorkspaceRoots(paths: readonly string[] | null): void;
  fireWorkspaceFoldersChange(): void;
  setThemeKind(kind: number): void;
  /** Fires `vscode.lm.onDidChangeChatModels` (a Copilot sign-in or model unload). */
  fireChatModelsChanged(): void;
  /** Replaces the selectable chat model table (e.g. to simulate a sign-out). */
  setChatModels(specs: readonly MockChatModelSpec[]): void;
  executeCommand(commandId: string, ...args: unknown[]): Promise<unknown>;
}

const COLOR_THEME_KIND = {
  Light: 1,
  Dark: 2,
  HighContrast: 3,
  HighContrastLight: 4,
} as const;

function createChatModel(record: MockChatModelRecord): Record<string, unknown> {
  const spec = record.spec;
  return {
    name: spec.name ?? spec.family,
    id: spec.id ?? spec.family,
    vendor: spec.vendor,
    family: spec.family,
    version: spec.version ?? "1.0.0",
    maxInputTokens: 128_000,
    async countTokens(): Promise<number> {
      return 1;
    },
    async sendRequest(
      messages: readonly unknown[],
      options?: unknown,
      token?: { readonly isCancellationRequested: boolean },
    ): Promise<{ readonly stream: AsyncIterable<unknown> }> {
      record.requests.push({ messages, options });
      if (spec.failWith !== undefined) {
        throw spec.failWith;
      }
      const chunks = spec.chunks ?? [];
      const failAfter = spec.failAfterChunks;
      return {
        stream: (async function* streamParts(): AsyncGenerator<unknown> {
          for (const [index, chunk] of chunks.entries()) {
            if (failAfter !== undefined && index >= failAfter) {
              throw new Error("mock chat model: stream failed");
            }
            if (token?.isCancellationRequested === true) {
              return;
            }
            yield new MockLanguageModelTextPart(chunk);
          }
        })(),
      };
    },
  };
}

/**
 * Creates one mock editor API plus its observation harness.
 *
 * @example
 * const mock = createMockVscode({ workspaceRoots: [fixture.root] });
 * installMockVscode(mock);
 * const extension = await import("../src/extension.js");
 * const runtime = extension.activate(context);
 */
export function createMockVscode(options: {
  readonly workspaceRoots?: readonly string[] | null;
  readonly language?: string;
  readonly themeKind?: number;
  readonly chatModels?: readonly MockChatModelSpec[];
  readonly failClipboard?: boolean;
} = {}): MockVscode {
  const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();
  const webviews: MockWebview[] = [];
  const panels: MockWebviewPanel[] = [];
  const openedExternalUrls: string[] = [];
  const clipboardWrites: string[] = [];
  const infoMessages: string[] = [];
  const errorMessages: string[] = [];
  const chatModels: MockChatModelRecord[] = (options.chatModels ?? []).map((spec) => ({
    spec,
    requests: [],
  }));
  const selectChatModelCalls: Array<Record<string, unknown> | undefined> = [];

  let workspaceRoots: readonly string[] | null = options.workspaceRoots ?? null;
  let themeKind = options.themeKind ?? COLOR_THEME_KIND.Dark;
  let sidebarProvider: unknown = null;
  let sidebarView: MockWebviewView | null = null;
  let workspaceFoldersListener: (() => void) | null = null;
  let colorThemeListener: (() => void) | null = null;
  let chatModelsListener: (() => void) | null = null;

  const buildWorkspaceFolders = (paths: readonly string[]): unknown[] =>
    paths.map((root, index) => ({
      uri: MockUri.file(root),
      name: root.split("/").filter((segment) => segment.length > 0).pop() ?? root,
      index,
    }));

  const api: Record<string, unknown> = {
    Uri: MockUri,
    ColorThemeKind: COLOR_THEME_KIND,
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    EventEmitter: class MockEventEmitter {
      readonly event = (): { dispose(): void } => disposable(() => undefined);
      fire(): void {}
      dispose(): void {}
    },
    LanguageModelChatMessage: MockLanguageModelChatMessage,
    LanguageModelTextPart: MockLanguageModelTextPart,
    CancellationTokenSource: MockCancellationTokenSource,
  };

  const windowApi = {
    get activeColorTheme(): { kind: number } {
      return { kind: themeKind };
    },
    onDidChangeActiveColorTheme: (listener: () => void): { dispose(): void } => {
      colorThemeListener = listener;
      return disposable(() => {
        if (colorThemeListener === listener) {
          colorThemeListener = null;
        }
      });
    },
    registerWebviewViewProvider: (
      viewId: string,
      provider: unknown,
    ): { dispose(): void } => {
      sidebarProvider = { viewId, provider };
      return disposable(() => {
        sidebarProvider = null;
      });
    },
    createWebviewPanel: (
      viewType: string,
      title: string,
      _showOptions: unknown,
      panelOptions: Record<string, unknown> = {},
    ): MockWebviewPanel => {
      const panel = new MockWebviewPanel(viewType, title, panelOptions);
      panels.push(panel);
      webviews.push(panel.webview);
      return panel;
    },
    showInformationMessage: async (message: string): Promise<string | undefined> => {
      infoMessages.push(message);
      return undefined;
    },
    showWarningMessage: async (message: string, ..._items: string[]): Promise<string | undefined> => {
      infoMessages.push(message);
      return undefined;
    },
    showErrorMessage: async (message: string): Promise<string | undefined> => {
      errorMessages.push(message);
      return undefined;
    },
  };

  const workspaceApi = {
    get workspaceFolders(): unknown {
      return workspaceRoots === null ? undefined : buildWorkspaceFolders(workspaceRoots);
    },
    onDidChangeWorkspaceFolders: (listener: () => void): { dispose(): void } => {
      workspaceFoldersListener = listener;
      return disposable(() => {
        if (workspaceFoldersListener === listener) {
          workspaceFoldersListener = null;
        }
      });
    },
    getConfiguration: () => ({
      get: <T>(_section: string, fallback?: T): T | undefined => fallback,
      has: () => false,
      update: async () => undefined,
    }),
  };

  const commandsApi = {
    registerCommand: (
      commandId: string,
      callback: (...args: unknown[]) => unknown,
    ): { dispose(): void } => {
      registeredCommands.set(commandId, callback);
      return disposable(() => registeredCommands.delete(commandId));
    },
    executeCommand: async (commandId: string, ...args: unknown[]): Promise<unknown> => {
      const callback = registeredCommands.get(commandId);
      return callback === undefined ? undefined : callback(...args);
    },
  };

  const envApi = {
    appName: "Mock Code-OSS",
    language: options.language ?? "en",
    clipboard: {
      readText: async (): Promise<string> => clipboardWrites[clipboardWrites.length - 1] ?? "",
      writeText: async (value: string): Promise<void> => {
        if (options.failClipboard === true) {
          throw new Error("mock clipboard write failed");
        }
        clipboardWrites.push(value);
      },
    },
    openExternal: async (uri: { toString(): string }): Promise<boolean> => {
      openedExternalUrls.push(uri.toString());
      return true;
    },
  };

  const lmApi = {
    onDidChangeChatModels: (listener: () => void): { dispose(): void } => {
      chatModelsListener = listener;
      return disposable(() => {
        if (chatModelsListener === listener) {
          chatModelsListener = null;
        }
      });
    },
    selectChatModels: async (
      selector?: Record<string, unknown>,
    ): Promise<Record<string, unknown>[]> => {
      selectChatModelCalls.push(selector);
      const models = chatModels.map(createChatModel);
      if (selector === undefined) {
        return models;
      }
      return models.filter((model) => {
        for (const [key, value] of Object.entries(selector)) {
          if (model[key] !== value) {
            return false;
          }
        }
        return true;
      });
    },
  };

  Object.assign(api, {
    window: windowApi,
    workspace: workspaceApi,
    commands: commandsApi,
    env: envApi,
    lm: lmApi,
  });

  const mock: MockVscode = {
    api,
    registeredCommands,
    webviews,
    panels,
    openedExternalUrls,
    clipboardWrites,
    infoMessages,
    errorMessages,
    chatModels,
    selectChatModelCalls,
    panel(): MockWebviewPanel | null {
      return panels.length === 0 ? null : (panels[panels.length - 1] ?? null);
    },
    sidebarProvider(): unknown {
      return sidebarProvider;
    },
    openSidebarView(): MockWebviewView {
      if (sidebarView === null) {
        sidebarView = new MockWebviewView("wikiwiz.sidebarView");
      }
      const registered = sidebarProvider as
        | { provider?: { resolveWebviewView?: (view: unknown, context: unknown, token: unknown) => unknown } }
        | null;
      const provider = registered?.provider;
      if (provider === undefined || typeof provider.resolveWebviewView !== "function") {
        throw new Error("mock vscode: no webview view provider is registered");
      }
      void provider.resolveWebviewView(
        sidebarView,
        { state: undefined },
        { isCancellationRequested: false, onCancellationRequested: () => disposable(() => undefined) },
      );
      if (!webviews.includes(sidebarView.webview)) {
        webviews.push(sidebarView.webview);
      }
      return sidebarView;
    },
    setWorkspaceRoots(paths: readonly string[] | null): void {
      workspaceRoots = paths;
    },
    fireWorkspaceFoldersChange(): void {
      workspaceFoldersListener?.();
    },
    setThemeKind(kind: number): void {
      themeKind = kind;
      colorThemeListener?.();
    },
    fireChatModelsChanged(): void {
      chatModelsListener?.();
    },
    setChatModels(specs: readonly MockChatModelSpec[]): void {
      chatModels.length = 0;
      for (const spec of specs) {
        chatModels.push({ spec, requests: [] });
      }
    },
    async executeCommand(commandId: string, ...args: unknown[]): Promise<unknown> {
      return commandsApi.executeCommand(commandId, ...args);
    },
  };

  return mock;
}

declare global {
  // eslint-disable-next-line no-var
  var __WIKIWIZ_VSCODE_API__: Record<string, unknown> | undefined;
}

/**
 * Publishes the mock for the virtual `vscode` module and for the CJS shim that
 * `test/bundle.test.ts` places beside the packaged `dist/extension.cjs`.
 */
export function installMockVscode(mock: MockVscode): void {
  globalThis.__WIKIWIZ_VSCODE_API__ = mock.api;
}
