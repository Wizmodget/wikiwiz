/**
 * Offline Structural `vscode` Extension Host & Webview API Declarations (`D013`, `WOS-86`).
 *
 * Allows `tsc -b` to compile and typecheck `@wikiwiz/vscode` 100% offline inside
 * `./Scripts/verify.sh` without requiring external `@types/vscode` npm downloads.
 * Covers the audited Code-OSS `^1.90.0` surface used across VS Code, Cursor,
 * Google Antigravity, Windsurf, AWS Kiro, and Cline / Roo Code / Kilo Code (`WOS-91`).
 */

declare module "vscode" {
  export interface Disposable {
    dispose(): unknown;
  }

  export type Event<T> = (
    listener: (e: T) => unknown,
    thisArgs?: unknown,
    disposables?: Disposable[],
  ) => Disposable;

  export class EventEmitter<T> implements Disposable {
    readonly event: Event<T>;
    fire(data: T): void;
    dispose(): void;
  }

  export interface CancellationToken {
    readonly isCancellationRequested: boolean;
    readonly onCancellationRequested: Event<unknown>;
  }

  export class CancellationTokenSource implements Disposable {
    readonly token: CancellationToken;
    cancel(): void;
    dispose(): void;
  }

  export class Uri {
    readonly scheme: string;
    readonly authority: string;
    readonly path: string;
    readonly query: string;
    readonly fragment: string;
    readonly fsPath: string;
    static file(path: string): Uri;
    static parse(value: string, strict?: boolean): Uri;
    static joinPath(base: Uri, ...pathSegments: string[]): Uri;
    with(change: {
      scheme?: string;
      authority?: string;
      path?: string;
      query?: string;
      fragment?: string;
    }): Uri;
    toString(skipEncoding?: boolean): string;
  }

  export interface Memento {
    keys(): readonly string[];
    get<T>(key: string): T | undefined;
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): Thenable<void>;
  }

  export enum ExtensionMode {
    Production = 1,
    Development = 2,
    Test = 3,
  }

  export interface ExtensionContext {
    readonly subscriptions: Disposable[];
    readonly extensionUri: Uri;
    readonly extensionPath: string;
    readonly workspaceState: Memento;
    readonly globalState: Memento;
    readonly storageUri?: Uri;
    readonly globalStorageUri?: Uri;
    readonly extensionMode?: ExtensionMode;
  }

  export enum ColorThemeKind {
    Light = 1,
    Dark = 2,
    HighContrast = 3,
    HighContrastLight = 4,
  }

  export interface ColorTheme {
    readonly kind: ColorThemeKind;
  }

  export enum ViewColumn {
    Active = -1,
    Beside = -2,
    One = 1,
    Two = 2,
    Three = 3,
  }

  export interface WebviewOptions {
    readonly enableScripts?: boolean;
    readonly enableForms?: boolean;
    readonly enableCommandUris?: boolean | readonly string[];
    readonly localResourceRoots?: readonly Uri[];
  }

  export interface WebviewPanelOptions {
    readonly enableFindWidget?: boolean;
    readonly retainContextWhenHidden?: boolean;
  }

  export interface Webview {
    options: WebviewOptions;
    html: string;
    readonly cspSource: string;
    readonly onDidReceiveMessage: Event<unknown>;
    postMessage(message: unknown): Thenable<boolean>;
    asWebviewUri(localResource: Uri): Uri;
  }

  export interface WebviewView {
    readonly viewType: string;
    readonly webview: Webview;
    title?: string;
    description?: string;
    badge?: { readonly tooltip: string; readonly value: number } | undefined;
    readonly visible: boolean;
    readonly onDidDispose: Event<void>;
    readonly onDidChangeVisibility: Event<void>;
    show(preserveFocus?: boolean): void;
  }

  export interface WebviewViewResolveContext<T = unknown> {
    readonly state: T | undefined;
  }

  export interface WebviewViewProvider {
    resolveWebviewView(
      webviewView: WebviewView,
      context: WebviewViewResolveContext,
      token: CancellationToken,
    ): Thenable<void> | void;
  }

  export interface WebviewPanel extends Disposable {
    readonly viewType: string;
    title: string;
    iconPath?: Uri | { readonly light: Uri; readonly dark: Uri };
    readonly webview: Webview;
    readonly options: WebviewPanelOptions;
    readonly viewColumn: ViewColumn | undefined;
    readonly active: boolean;
    readonly visible: boolean;
    readonly onDidDispose: Event<void>;
    readonly onDidChangeViewState: Event<{ readonly webviewPanel: WebviewPanel }>;
    reveal(viewColumn?: ViewColumn, preserveFocus?: boolean): void;
  }

  export interface WorkspaceFolder {
    readonly uri: Uri;
    readonly name: string;
    readonly index: number;
  }

  export interface WorkspaceFoldersChangeEvent {
    readonly added: readonly WorkspaceFolder[];
    readonly removed: readonly WorkspaceFolder[];
  }

  export interface WorkspaceConfiguration {
    get<T>(section: string): T | undefined;
    get<T>(section: string, defaultValue: T): T;
    has(section: string): boolean;
    update(section: string, value: unknown, configurationTarget?: boolean | number): Thenable<void>;
  }

  export namespace workspace {
    export const workspaceFolders: readonly WorkspaceFolder[] | undefined;
    export const onDidChangeWorkspaceFolders: Event<WorkspaceFoldersChangeEvent>;
    export function getConfiguration(section?: string): WorkspaceConfiguration;
  }

  export namespace window {
    export let activeColorTheme: ColorTheme;
    export const onDidChangeActiveColorTheme: Event<ColorTheme>;
    export function registerWebviewViewProvider(
      viewId: string,
      provider: WebviewViewProvider,
      options?: { readonly webviewOptions?: { readonly retainContextWhenHidden?: boolean } },
    ): Disposable;
    export function createWebviewPanel(
      viewType: string,
      title: string,
      showOptions: ViewColumn | { readonly viewColumn: ViewColumn; readonly preserveFocus?: boolean },
      options?: WebviewPanelOptions & WebviewOptions,
    ): WebviewPanel;
    export function showInformationMessage(message: string, ...items: string[]): Thenable<string | undefined>;
    export function showWarningMessage(message: string, ...items: string[]): Thenable<string | undefined>;
    export function showErrorMessage(message: string, ...items: string[]): Thenable<string | undefined>;
  }

  export namespace commands {
    export function registerCommand(
      command: string,
      callback: (...args: any[]) => unknown,
      thisArg?: unknown,
    ): Disposable;
    export function executeCommand<T = unknown>(command: string, ...rest: unknown[]): Thenable<T>;
    export function getCommands(filterInternal?: boolean): Thenable<string[]>;
  }

  export interface Clipboard {
    readText(): Thenable<string>;
    writeText(value: string): Thenable<void>;
  }

  export namespace env {
    export const appName: string;
    export const language: string;
    export const clipboard: Clipboard;
    export function openExternal(target: Uri): Thenable<boolean>;
  }

  // ============================================================================
  // `vscode.lm` Language Model API (`^1.90.0` — Copilot / Cursor / Code-OSS LM)
  // ============================================================================

  export enum LanguageModelChatMessageRole {
    User = 1,
    Assistant = 2,
  }

  export class LanguageModelTextPart {
    value: string;
    constructor(value: string);
  }

  export class LanguageModelChatMessage {
    role: LanguageModelChatMessageRole;
    content: Array<LanguageModelTextPart | unknown>;
    name?: string;
    static User(content: string | Array<LanguageModelTextPart>, name?: string): LanguageModelChatMessage;
    static Assistant(content: string | Array<LanguageModelTextPart>, name?: string): LanguageModelChatMessage;
    constructor(
      role: LanguageModelChatMessageRole,
      content: string | Array<LanguageModelTextPart>,
      name?: string,
    );
  }

  export interface LanguageModelChatSelector {
    readonly vendor?: string;
    readonly family?: string;
    readonly version?: string;
    readonly id?: string;
  }

  export interface LanguageModelChatRequestOptions {
    readonly justification?: string;
    readonly modelOptions?: Readonly<Record<string, unknown>>;
  }

  export interface LanguageModelChatResponse {
    readonly stream: AsyncIterable<LanguageModelTextPart | unknown>;
    readonly text: AsyncIterable<string>;
  }

  export interface LanguageModelChat {
    readonly name: string;
    readonly id: string;
    readonly vendor: string;
    readonly family: string;
    readonly version: string;
    readonly maxInputTokens: number;
    sendRequest(
      messages: LanguageModelChatMessage[],
      options?: LanguageModelChatRequestOptions,
      token?: CancellationToken,
    ): Thenable<LanguageModelChatResponse>;
    countTokens(text: string | LanguageModelChatMessage, token?: CancellationToken): Thenable<number>;
  }

  export namespace lm {
    export const onDidChangeChatModels: Event<void>;
    export function selectChatModels(selector?: LanguageModelChatSelector): Thenable<LanguageModelChat[]>;
  }
}

interface VsCodeWebviewApi<TState = unknown> {
  postMessage(message: unknown): void;
  getState(): TState | undefined;
  setState<T extends TState | undefined>(newState: T): T;
}

declare function acquireVsCodeApi<TState = unknown>(): VsCodeWebviewApi<TState>;
