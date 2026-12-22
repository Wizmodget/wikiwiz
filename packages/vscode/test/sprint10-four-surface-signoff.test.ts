/**
 * Sprint 10 Final Sign-Off: 4-Surface Cross-Harness Shared-Vault Interoperability Eval &
 * Packaged `.vsix` Audit (`WOS-93`, `P-WOS-44`, `P-WOS-45`, `D012`, `D013`).
 *
 * Exercises one real multi-workspace Git vault topology (`org-wiki` parent + `product-a <-> product-b`
 * peers + `client-walled` walled garden) concurrently across all **four** Sprint 10 harness surfaces
 * with `DSH_HOME` unset across every external harness:
 *
 * 1. `wikiwiz-dsh-plugin` Host (`dist/host-bundle.js`) + Browser `createFetchRpcClient`,
 * 2. Spawned `wikiwiz mcp` (`@wikiwiz/mcp`) long-lived stdio JSON-RPC 2.0 child process,
 * 3. Spawned `wikiwiz hook pre-tool-use` child processes across **Claude Code**, **Cursor**,
 *    **Codex**, and **Google Antigravity** `PreToolUse` envelopes, and
 * 4. Packaged `@wikiwiz/vscode` (`extension/dist/extension.cjs` + `extension/dist/webview.js`
 *    inflated straight out of `dist/wikiwiz-vscode-1.0.0.vsix` and mounted over `postMessage`).
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

import { createIndexStore, openIndexSidecar } from "@wikiwiz/core";
import { createFetchRpcClient } from "@wikiwiz/ui";
import type {
  NodeGetResult,
  NodesListResult,
  ProposalReviewResult,
  ProposalsListResult,
  TelemetryCatchUpResult,
  WorkspaceStatusResult,
} from "@wikiwiz/runtime/contracts";

import {
  WIKIWIZ_WEBVIEW_BOOT_ID,
  WIKIWIZ_WEBVIEW_ROOT_ID,
} from "../src/contracts.js";
import {
  MockUri,
  createMockVscode,
  installMockVscode,
  type MockVscode,
} from "./helpers/mock-vscode.js";
import {
  createVaultFixture,
  relativeVaultPath,
  type FixtureNode,
  type VaultFixture,
} from "./helpers/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const vscodePkgRoot = path.resolve(currentDir, "../../..");
const repoRoot = path.resolve(vscodePkgRoot, "../..");
const cliEntryPath = path.join(repoRoot, "packages/cli/dist/index.js");
const dshHostBundlePath = path.join(repoRoot, "packages/dsh-plugin/dist/host-bundle.js");

interface PackagerModule {
  buildVsixPackage(): {
    outPath: string;
    entries: readonly string[];
    byteLength: number;
    sha256: string;
  };
  readZipArchive(buffer: Buffer): Array<{
    name: string;
    method: number;
    crc32: number;
    compressedSize: number;
    uncompressedSize: number;
    data: Buffer;
  }>;
  crc32(bytes: Buffer): number;
}

async function loadPackager(): Promise<PackagerModule> {
  const moduleUrl = pathToFileURL(path.join(vscodePkgRoot, "scripts/package-vsix.mjs")).href;
  return (await import(moduleUrl)) as unknown as PackagerModule;
}

/** Builds a clean `$DSH_HOME`-free child environment pinned to a disposable `$WIKIWIZ_HOME`. */
function makeExternalHarnessEnv(wikiwizHome: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, WIKIWIZ_HOME: wikiwizHome };
  delete env.DSH_HOME;
  delete env.WIKIWIZ_WORKSPACE;
  delete env.WIKIWIZ_SESSION_ID;
  return env;
}

/** Live newline-delimited JSON-RPC 2.0 client over a spawned `wikiwiz mcp` child process. */
class LiveMcpChildClient {
  readonly stderrChunks: string[] = [];
  private readonly child;
  private stdoutBuffer = "";
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (frame: Record<string, unknown>) => void;
      reject: (error: Error) => void;
    }
  >();

  constructor(cwd: string, env: NodeJS.ProcessEnv) {
    this.child = spawn(process.execPath, [cliEntryPath, "mcp", "--workspace", cwd], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrChunks.push(chunk);
    });
    this.child.stdout.on("data", (chunk: string) => {
      this.stdoutBuffer += chunk;
      let newlineIndex = this.stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = this.stdoutBuffer.slice(0, newlineIndex);
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
        assert.equal(
          line.endsWith("\r"),
          false,
          `MCP stdout frame must be LF-delimited JSON: ${line.slice(0, 120)}`,
        );
        const parsed = JSON.parse(line) as Record<string, unknown>;
        assert.equal(parsed.jsonrpc, "2.0", `non-JSON-RPC line on MCP stdout: ${line}`);
        const id = typeof parsed.id === "number" ? parsed.id : null;
        if (id !== null) {
          const waiter = this.pending.get(id);
          if (waiter !== undefined) {
            this.pending.delete(id);
            waiter.resolve(parsed);
          }
        }
        newlineIndex = this.stdoutBuffer.indexOf("\n");
      }
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `MCP request #${id} (${method}) timed out; stderr=${this.stderrChunks.join("")}`,
          ),
        );
      }, 15_000);
      this.pending.set(id, {
        resolve: (frame) => {
          clearTimeout(timer);
          resolve(frame);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.child.stdin.write(`${payload}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    });
    this.child.stdin.write(`${payload}\n`);
  }

  async close(): Promise<number | null> {
    return new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve(null);
      }, 5_000);
      this.child.once("close", (code) => {
        clearTimeout(timer);
        assert.equal(
          this.stdoutBuffer,
          "",
          `unterminated trailing bytes on MCP stdout: ${this.stdoutBuffer}`,
        );
        resolve(code);
      });
      this.child.stdin.end();
    });
  }
}

interface HookSubprocessResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one real `wikiwiz hook pre-tool-use` child process with piped stdin JSON. */
function runHookSubprocess(options: {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly payload: Record<string, unknown>;
  readonly extraArgs?: readonly string[];
}): HookSubprocessResult {
  const result = spawnSync(
    process.execPath,
    [cliEntryPath, "hook", "pre-tool-use", ...(options.extraArgs ?? [])],
    {
      cwd: options.cwd,
      env: options.env,
      input: `${JSON.stringify(options.payload)}\n`,
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** Minimal sandbox DOM capable of booting the packaged `extension/dist/webview.js` IIFE in `node:vm`. */
function mountInflatedWebviewBundleInSandbox(options: {
  readonly webviewJsSource: string;
  readonly surface: "editor-panel" | "sidebar";
  readonly colorScheme: "dark" | "light";
  readonly width: number;
  readonly postToExtension: (message: unknown) => void;
}): {
  readonly deliverFromExtension: (message: unknown) => void;
  readonly textContent: () => string;
  readonly hasBootPlaceholder: () => boolean;
} {
  class MiniStyle {
    private readonly props = new Map<string, string>();
    setProperty(k: string, v: string): void {
      this.props.set(k, v);
    }
    removeProperty(k: string): void {
      this.props.delete(k);
    }
    getPropertyValue(k: string): string {
      return this.props.get(k) ?? "";
    }
  }

  class MiniNode {
    nodeType: number;
    nodeValue: string | null;
    parentNode: MiniElement | null = null;
    childNodes: MiniNode[] = [];

    constructor(nodeType: number, nodeValue: string | null = null) {
      this.nodeType = nodeType;
      this.nodeValue = nodeValue;
    }

    get firstChild(): MiniNode | null {
      return this.childNodes[0] ?? null;
    }

    get nextSibling(): MiniNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }

    get textContent(): string {
      if (this.nodeType === 3) return this.nodeValue ?? "";
      return this.childNodes.map((c) => c.textContent).join("");
    }

    set textContent(next: string) {
      if (this.nodeType === 3) {
        this.nodeValue = next;
        return;
      }
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = next.length > 0 ? [new MiniNode(3, next)] : [];
      for (const child of this.childNodes) child.parentNode = this as unknown as MiniElement;
    }
  }

  class MiniElement extends MiniNode {
    readonly tagName: string;
    readonly style = new MiniStyle();
    readonly dataset: Record<string, string> = {};
    private readonly attrs = new Map<string, string>();
    private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

    constructor(tagName: string) {
      super(1, null);
      this.tagName = tagName.toUpperCase();
    }

    setAttribute(name: string, value: string): void {
      const str = String(value);
      this.attrs.set(name, str);
      if (name.startsWith("data-")) {
        const camel = name
          .slice(5)
          .replace(/-([a-z])/gu, (_m, ch: string) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    removeAttribute(name: string): void {
      this.attrs.delete(name);
    }

    appendChild<T extends MiniNode>(child: T): T {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
      if (ref === null) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      child.parentNode = this;
      if (idx < 0) {
        this.childNodes.push(child);
      } else {
        this.childNodes.splice(idx, 0, child);
      }
      return child;
    }

    removeChild<T extends MiniNode>(child: T): T {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    addEventListener(type: string, fn: (ev: unknown) => void): void {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }

    removeEventListener(type: string, fn: (ev: unknown) => void): void {
      this.listeners.get(type)?.delete(fn);
    }

    findById(id: string): MiniElement | null {
      if (this.getAttribute("id") === id) return this;
      for (const child of this.childNodes) {
        if (child instanceof MiniElement) {
          const hit = child.findById(id);
          if (hit) return hit;
        }
      }
      return null;
    }

    querySelector(selector: string): MiniElement | null {
      const attrMatch = /^([a-zA-Z0-9-]+)?\[([a-zA-Z0-9-]+)\s*=\s*"?([^"\]]*)"?\]$/u.exec(
        selector.trim(),
      );
      const matches = (el: MiniElement): boolean => {
        if (attrMatch) {
          const tag = attrMatch[1];
          const attr = attrMatch[2] as string;
          const val = attrMatch[3] as string;
          return (
            (tag === undefined || el.tagName === tag.toUpperCase()) &&
            el.getAttribute(attr) === val
          );
        }
        return el.tagName === selector.trim().toUpperCase();
      };
      const walk = (el: MiniElement): MiniElement | null => {
        for (const child of el.childNodes) {
          if (child instanceof MiniElement) {
            if (matches(child)) return child;
            const nested = walk(child);
            if (nested) return nested;
          }
        }
        return null;
      };
      return walk(this);
    }
  }

  const htmlEl = new MiniElement("html");
  htmlEl.setAttribute("data-ww-color-scheme", options.colorScheme);
  const headEl = htmlEl.appendChild(new MiniElement("head"));
  const bodyEl = htmlEl.appendChild(new MiniElement("body"));
  bodyEl.setAttribute("data-ww-surface", options.surface);
  bodyEl.setAttribute("data-ww-color-scheme", options.colorScheme);

  const bootEl = bodyEl.appendChild(new MiniElement("div"));
  bootEl.setAttribute("id", WIKIWIZ_WEBVIEW_BOOT_ID);
  bootEl.textContent = "Loading your organizational context...";

  const rootEl = bodyEl.appendChild(new MiniElement("div"));
  rootEl.setAttribute("id", WIKIWIZ_WEBVIEW_ROOT_ID);

  const windowListeners = new Map<string, Set<(event: { readonly data?: unknown }) => void>>();
  const fakeWindow = {
    innerWidth: options.width,
    innerHeight: 900,
    addEventListener(type: string, listener: (event: { readonly data?: unknown }) => void): void {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(
      type: string,
      listener: (event: { readonly data?: unknown }) => void,
    ): void {
      windowListeners.get(type)?.delete(listener);
    },
    matchMedia: (query: string) => ({
      matches: query.includes("max-width") ? options.width <= 720 : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  };

  const fakeDocument = {
    readyState: "complete",
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => new MiniNode(3, text),
    getElementById: (id: string) => htmlEl.findById(id),
    querySelector: (sel: string) => htmlEl.querySelector(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };

  let stateValue: unknown = undefined;
  const context = vm.createContext({
    window: fakeWindow,
    document: fakeDocument,
    navigator: { language: "en-US" },
    innerWidth: options.width,
    innerHeight: 900,
    acquireVsCodeApi: () => ({
      postMessage(message: unknown): void {
        options.postToExtension(message);
      },
      getState: () => stateValue,
      setState: (next: unknown) => {
        stateValue = next;
      },
    }),
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Promise,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    console,
  });
  (context as Record<string, unknown>).globalThis = context;

  vm.runInContext(options.webviewJsSource, context, { filename: "extension/dist/webview.js" });

  return {
    deliverFromExtension(message: unknown): void {
      for (const listener of [...(windowListeners.get("message") ?? [])]) {
        listener({ data: message });
      }
    },
    textContent(): string {
      return rootEl.textContent;
    },
    hasBootPlaceholder(): boolean {
      return htmlEl.findById(WIKIWIZ_WEBVIEW_BOOT_ID) !== null;
    },
  };
}

/** Extracts the packaged `.vsix` to a clean temporary directory without `node_modules/@wikiwiz/*`. */
function stageUnpackedVsixExtension(
  entries: ReadonlyArray<{ readonly name: string; readonly data: Buffer }>,
  mock: MockVscode,
): {
  readonly extensionDir: string;
  readonly entryPath: string;
  readonly webviewJsSource: string;
  readonly cleanup: () => void;
} {
  installMockVscode(mock);
  const unpackRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wos-93-vsix-unpack-"));
  for (const entry of entries) {
    const dest = path.join(unpackRoot, ...entry.name.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.data);
  }
  // Provide ONLY the editor-injected `vscode` module — zero `@wikiwiz/*` or third-party packages.
  const vscodeShimDir = path.join(unpackRoot, "node_modules", "vscode");
  fs.mkdirSync(vscodeShimDir, { recursive: true });
  fs.writeFileSync(
    path.join(vscodeShimDir, "package.json"),
    `${JSON.stringify({ name: "vscode", version: "0.0.0", main: "index.cjs" }, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(vscodeShimDir, "index.cjs"),
    '"use strict";\nmodule.exports = globalThis.__WIKIWIZ_VSCODE_API__;\n',
    "utf8",
  );

  const extensionDir = path.join(unpackRoot, "extension");
  const entryPath = path.join(extensionDir, "dist", "extension.cjs");
  const webviewJsSource = fs.readFileSync(path.join(extensionDir, "dist", "webview.js"), "utf8");
  return {
    extensionDir,
    entryPath,
    webviewJsSource,
    cleanup(): void {
      fs.rmSync(unpackRoot, { recursive: true, force: true });
    },
  };
}

test(
  "WOS-93 Sprint 10 Sign-Off: 4-surface shared-vault interoperability eval across DSH + MCP + Hook (4 harnesses) + packaged Code-OSS .vsix",
  async (t) => {
    // -------------------------------------------------------------------------
    // 0. Audit packaged `packages/vscode/dist/wikiwiz-vscode-1.0.0.vsix`
    // -------------------------------------------------------------------------
    const packager = await loadPackager();
    const builtVsix = packager.buildVsixPackage();
    const vscodePkgVersion = (
      JSON.parse(fs.readFileSync(path.join(vscodePkgRoot, "package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    assert.equal(path.basename(builtVsix.outPath), `wikiwiz-vscode-${vscodePkgVersion}.vsix`);
    const rawVsixBytes = fs.readFileSync(builtVsix.outPath);
    const vsixEntries = packager.readZipArchive(rawVsixBytes);
    assert.deepEqual(
      vsixEntries.map((entry) => entry.name).sort(),
      [
        "[Content_Types].xml",
        "extension.vsixmanifest",
        "extension/CHANGELOG.md",
        "extension/LICENSE.txt",
        "extension/NOTICE.txt",
        "extension/README.md",
        "extension/dist/extension.cjs",
        "extension/dist/webview.js",
        "extension/icon.png",
        "extension/icon.svg",
        "extension/package.json",
      ],
    );
    for (const entry of vsixEntries) {
      assert.equal(entry.crc32, packager.crc32(entry.data), `CRC-32 mismatch on ${entry.name}`);
    }
    const packagedManifestJson = JSON.parse(
      vsixEntries.find((entry) => entry.name === "extension/package.json")!.data.toString("utf8"),
    ) as Record<string, unknown>;
    assert.equal(packagedManifestJson.dependencies, undefined, ".vsix must have 0 npm runtime dependencies");
    assert.equal(packagedManifestJson.devDependencies, undefined, ".vsix must omit devDependencies");
    assert.equal(packagedManifestJson.main, "./dist/extension.cjs");

    // -------------------------------------------------------------------------
    // 1. Seed 4-vault Git topology (`org-wiki` parent + `product-a <-> product-b`
    //    peers + `client-walled` walled garden) in a `$DSH_HOME`-free sandbox
    // -------------------------------------------------------------------------
    const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wos-93-four-surface-"));
    t.after(() => {
      fs.rmSync(sandboxRoot, { recursive: true, force: true });
    });
    const wikiwizHome = path.join(sandboxRoot, "wikiwiz-home");
    fs.mkdirSync(wikiwizHome, { recursive: true });
    const externalEnv = makeExternalHarnessEnv(wikiwizHome);
    assert.equal(externalEnv.DSH_HOME, undefined, "external harness env must be 100% $DSH_HOME-free");

    const orgWikiDir = path.join(sandboxRoot, "org-hub", "org-wiki");
    const productADir = path.join(sandboxRoot, "work", "product-a");
    const productBDir = path.join(sandboxRoot, "work", "product-b");
    const clientWalledDir = path.join(sandboxRoot, "clients", "client-walled");

    const orgNodes: readonly FixtureNode[] = [
      {
        id: "D001-org-truth",
        type: "decision",
        status: "ratified-decision",
        title: "D001: Organization Git Truth",
        scopes: ["domain:architecture", "domain:governance"],
        body: "All Acme engineering repositories share signed-off governance from org-wiki.",
      },
      {
        id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
        type: "decision",
        status: "ratified-decision",
        title: "D009: Two-Horizon Routing",
        scopes: ["domain:context-management"],
        invariants: { home_max_words_budget: 350 },
        body: "Active sprint issues live in Linear; long-horizon bets live in wiki/.",
      },
      {
        id: "landmine-org-shared-auth",
        type: "landmine",
        status: "active-truth",
        title: "Landmine: Rotate Shared Auth Keys Safely",
        scopes: ["path:src/auth/**"],
        links: { "derives-from": ["D001-org-truth"] },
        body: "Never hardcode static bearer tokens inside src/auth/** handlers.",
      },
    ];

    const productANodes: readonly FixtureNode[] = [
      {
        id: "home",
        type: "playbook",
        status: "active-truth",
        delivery: "shipped",
        title: "Home",
        relativePath: "wiki/home.md",
        scopes: ["domain:product-a"],
        body: [
          "Product A powers Acme's checkout API.",
          "",
          "## History",
          "",
          "Built on shared Acme org truth.",
          "",
          "## Principles and values",
          "",
          "Keep checkout fast, deterministic, and offline-verifiable.",
          "",
          "## Current state",
          "",
          "Ships API v2 handlers under src/api/.",
          "",
          "## Future direction",
          "",
          "Expand cross-service idempotency with Product B.",
        ].join("\n"),
      },
      {
        id: "spec-product-a-api",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        title: "Spec: Product A Checkout API",
        relativePath: "wiki/specs/spec-product-a-api.md",
        scopes: ["path:src/api/**", "domain:product-a"],
        invariants: { api_version: 2 },
        body: "Checkout handlers under src/api/** enforce idempotency keys on every mutation.",
      },
      {
        id: "landmine-product-a-handler",
        type: "landmine",
        status: "active-truth",
        title: "Landmine: Never Mutate src/api Without Idempotency Check",
        relativePath: "wiki/landmines/landmine-product-a-handler.md",
        scopes: ["path:src/api/**"],
        links: { "derives-from": ["spec-product-a-api"] },
        body: "Every handler edit under src/api/** must preserve the X-Idempotency-Key check.",
      },
    ];

    const productBNodes: readonly FixtureNode[] = [
      {
        id: "spec-product-b-ledger",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        title: "Spec: Product B Settlement Ledger",
        relativePath: "wiki/specs/spec-product-b-ledger.md",
        scopes: ["domain:settlement", "domain:product-b"],
        body: "Product B reconciles settlement batches emitted by Product A.",
      },
    ];

    const clientWalledNodes: readonly FixtureNode[] = [
      {
        id: "spec-client-nda-vault",
        type: "spec",
        status: "active-truth",
        delivery: "shipped",
        title: "Spec: Client NDA Walled Vault",
        relativePath: "wiki/specs/spec-client-nda-vault.md",
        scopes: ["domain:nda-client"],
        body: "Confidential client engagement rules sealed inside walled-garden mode.",
      },
    ];

    // Pre-create roots so relativeVaultPath resolves cleanly across peers.
    for (const dir of [orgWikiDir, productADir, productBDir, clientWalledDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const orgWiki: VaultFixture = createVaultFixture({
      root: orgWikiDir,
      workspaceId: "org-wiki",
      name: "Acme Org Wiki",
      role: "org-root",
      siloId: "work",
      collectionId: "acme",
      nodes: orgNodes,
    });
    const productA: VaultFixture = createVaultFixture({
      root: productADir,
      workspaceId: "product-a",
      name: "Product A",
      role: "product-workspace",
      boundaryMode: "peers",
      inheritsFrom: relativeVaultPath(productADir, orgWikiDir),
      peers: [relativeVaultPath(productADir, productBDir)],
      siloId: "work",
      collectionId: "acme",
      nodes: productANodes,
    });
    const productB: VaultFixture = createVaultFixture({
      root: productBDir,
      workspaceId: "product-b",
      name: "Product B",
      role: "product-workspace",
      boundaryMode: "peers",
      inheritsFrom: relativeVaultPath(productBDir, orgWikiDir),
      peers: [relativeVaultPath(productBDir, productADir)],
      siloId: "work",
      collectionId: "acme",
      nodes: productBNodes,
    });
    const clientWalled: VaultFixture = createVaultFixture({
      root: clientWalledDir,
      workspaceId: "client-walled",
      name: "Client NDA Walled",
      role: "product-workspace",
      boundaryMode: "walled-garden",
      siloId: "work",
      nodes: clientWalledNodes,
    });
    void orgWiki;
    void productB;

    // Seed a real source file in `product-a` so working-tree edits & git status are realistic.
    productA.write("src/api/handler.ts", "export const apiVersion = 2;\n");
    productA.write("src/payments/charge.ts", "export const chargeV1 = true;\n");
    productA.gitCommitAll("seed src/api and src/payments");

    // Pin `$WIKIWIZ_HOME` in-process while surfaces 1 & 4 mount, and unset `$DSH_HOME`.
    const prevWikiwizHome = process.env.WIKIWIZ_HOME;
    const prevDshHome = process.env.DSH_HOME;
    const prevWikiwizWorkspace = process.env.WIKIWIZ_WORKSPACE;
    process.env.WIKIWIZ_HOME = wikiwizHome;
    delete process.env.DSH_HOME;
    process.env.WIKIWIZ_WORKSPACE = productA.root;
    t.after(() => {
      if (prevWikiwizHome === undefined) delete process.env.WIKIWIZ_HOME;
      else process.env.WIKIWIZ_HOME = prevWikiwizHome;
      if (prevDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevDshHome;
      if (prevWikiwizWorkspace === undefined) delete process.env.WIKIWIZ_WORKSPACE;
      else process.env.WIKIWIZ_WORKSPACE = prevWikiwizWorkspace;
    });

    // -------------------------------------------------------------------------
    // 2. Activate Surface 1: `wikiwiz-dsh-plugin` Host bundle + Browser `fetch` RPC
    // -------------------------------------------------------------------------
    const nodeRequire = createRequire(import.meta.url);
    const dshHostModule = nodeRequire(dshHostBundlePath) as {
      apply: (ctx: Record<string, unknown>) => () => void;
    };
    let registeredDshRpcFetch: ((req: Request) => Promise<Response>) | null = null;
    const registeredDshTools = new Map<string, unknown>();
    const disposeDshHost = dshHostModule.apply({
      tools: {
        register(tool: { name: string }): () => void {
          registeredDshTools.set(tool.name, tool);
          return () => registeredDshTools.delete(tool.name);
        },
      },
      skills: {
        registerProvider(): () => void {
          return () => undefined;
        },
      },
      connection: {
        fetch: {
          register(spec: { path: string; fetch: (req: Request) => Promise<Response> }): () => void {
            registeredDshRpcFetch = spec.fetch;
            return () => {
              registeredDshRpcFetch = null;
            };
          },
        },
      },
    });
    t.after(() => disposeDshHost());
    assert.equal(registeredDshTools.size, 7, "DSH Host must register all 7 canonical tools");
    assert.ok(registeredDshRpcFetch !== null, "DSH Host must register /api/wikiwiz/rpc");

    const dshBrowserRpc = createFetchRpcClient({
      endpoint: "api/wikiwiz/rpc",
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request("http://dsh.local/api/wikiwiz/rpc", {
          method: init?.method ?? "POST",
          headers: init?.headers as HeadersInit | undefined,
          body: init?.body as BodyInit | undefined,
          signal: init?.signal ?? undefined,
        });
        return registeredDshRpcFetch!(req);
      },
    });

    // -------------------------------------------------------------------------
    // 3. Activate Surface 4: Packaged `@wikiwiz/vscode` (`extension.cjs` + `webview.js`
    //    inflated from `wikiwiz-vscode-1.0.0.vsix`)
    // -------------------------------------------------------------------------
    const mockVscode = createMockVscode({
      workspaceRoots: [productA.root, clientWalled.root],
    });
    const unpackedVsix = stageUnpackedVsixExtension(vsixEntries, mockVscode);
    t.after(() => unpackedVsix.cleanup());

    const vsixRequire = createRequire(unpackedVsix.entryPath);
    const vsixExtension = vsixRequire(unpackedVsix.entryPath) as {
      activate(context: unknown): {
        workspaceRoot: string | null;
        additionalWorkspacePaths: readonly string[];
        openPanel(intent?: unknown): unknown;
        dispose(): void;
      };
      deactivate(): void;
    };
    const vscodeStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos-93-vscode-storage-"));
    t.after(() => fs.rmSync(vscodeStorageDir, { recursive: true, force: true }));
    const vscodeRuntime = vsixExtension.activate({
      subscriptions: [],
      extensionUri: MockUri.file(unpackedVsix.extensionDir),
      extensionPath: unpackedVsix.extensionDir,
      workspaceState: { keys: () => [], get: () => undefined, update: async () => undefined },
      globalState: { keys: () => [], get: () => undefined, update: async () => undefined },
      storageUri: MockUri.file(vscodeStorageDir),
    });
    t.after(() => {
      vscodeRuntime.dispose();
      vsixExtension.deactivate();
    });
    assert.equal(vscodeRuntime.workspaceRoot, productA.root);
    assert.deepEqual(vscodeRuntime.additionalWorkspacePaths, [clientWalled.root]);

    vscodeRuntime.openPanel({ kind: "workspace" });
    const editorWebview = mockVscode.panel()?.webview;
    assert.ok(editorWebview, "Code-OSS Editor WebviewPanel must open");
    const sidebarView = mockVscode.openSidebarView();
    const sidebarWebview = sidebarView.webview;

    // Boot the actual inflated `extension/dist/webview.js` inside a sandboxed VM bridged to the
    // sidebar Webview's `postMessage` transport (`webview.js` <-> `extension.cjs` <-> `@wikiwiz/runtime`).
    const originalSidebarPostMessage = sidebarWebview.postMessage.bind(sidebarWebview);
    let forwardHostPost: ((message: unknown) => void) | null = null;
    sidebarWebview.postMessage = async (message: unknown): Promise<boolean> => {
      const ok = await originalSidebarPostMessage(message);
      forwardHostPost?.(message);
      return ok;
    };
    const mountedSidebarDom = mountInflatedWebviewBundleInSandbox({
      webviewJsSource: unpackedVsix.webviewJsSource,
      surface: "sidebar",
      colorScheme: "dark",
      width: 360,
      postToExtension(message) {
        sidebarWebview.fire(message);
      },
    });
    forwardHostPost = (message: unknown) => {
      mountedSidebarDom.deliverFromExtension(message);
    };
    // Replay any messages the host already posted synchronously during `ww:ready`.
    for (const alreadySent of [...sidebarWebview.sent]) {
      mountedSidebarDom.deliverFromExtension(alreadySent);
    }
    assert.equal(
      mountedSidebarDom.hasBootPlaceholder(),
      false,
      "webview.js must remove #wikiwiz-webview-boot after mounting WikiWebShell",
    );
    // Let initial `workspace.status` + `nodes.list` + `home` RPC promises settle across postMessage.
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.ok(
      mountedSidebarDom.textContent().includes("Home") &&
        mountedSidebarDom.textContent().includes("Inbox"),
      `mounted webview.js must render Home & Inbox over postMessage; got: ${mountedSidebarDom.textContent().slice(0, 200)}`,
    );

    // -------------------------------------------------------------------------
    // 4. Spawn Surface 2: Live `wikiwiz mcp` child process (`$DSH_HOME`-free)
    // -------------------------------------------------------------------------
    const mcpClient = new LiveMcpChildClient(productA.root, externalEnv);
    t.after(async () => {
      await mcpClient.close();
    });

    const initFrame = await mcpClient.request("initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "wos-93-eval-client", version: "1.0.0" },
      _meta: { sessionId: "mcp-sprint10-session" },
    });
    const initResult = initFrame.result as {
      protocolVersion: string;
      instructions: string;
    };
    assert.equal(initResult.protocolVersion, "2025-03-26");
    assert.ok(initResult.instructions.includes("landmine-product-a-handler"));
    mcpClient.notify("notifications/initialized");

    const toolsListFrame = await mcpClient.request("tools/list");
    const mcpToolNames = (
      (toolsListFrame.result as { tools: Array<{ name: string }> }).tools ?? []
    ).map((tool) => tool.name);
    assert.deepEqual(mcpToolNames, [
      "context_compile",
      "node_read",
      "graph_impact",
      "proposals_submit",
      "wikiwiz_search",
      "wikiwiz_check",
      "wikiwiz_capture",
    ]);

    // -------------------------------------------------------------------------
    // 5. Verify 4-Vault `D012` Boundaries & `WOS-85` `SqlIndexStore.getNode` Provenance
    //    Across MCP, Code-OSS Webview, DSH Browser RPC, and Direct `index.sqlite`
    // -------------------------------------------------------------------------
    const vscodeNodesResp = await editorWebview.request("nodes.list", {
      workspacePath: productA.root,
      scopeMode: "unified-wizos",
    });
    assert.equal(vscodeNodesResp.ok, true);
    const vscodeNodes = (vscodeNodesResp.result as NodesListResult).items;
    const nodeIdsInProductA = vscodeNodes.map((item) => item.id).sort();
    // D021: local sidebar `nodes.list` excludes foreign-vault docs while `SqlIndexStore.getNode`,
    // `nodes.get`, MCP `node_read`, and hooks continue exposing connected cross-vault provenance.
    assert.deepEqual(nodeIdsInProductA, [
      "home",
      "landmine-product-a-handler",
      "spec-product-a-api",
    ]);
    assert.equal(
      vscodeNodes.every((item) => item.isLocal === true && item.owningWorkspaceId === "product-a"),
      true,
      "every item in local nodes.list must carry local CrossVaultProvenance",
    );
    assert.equal(
      nodeIdsInProductA.includes("spec-client-nda-vault"),
      false,
      "walled-garden vault must never leak into product-a",
    );

    // Walled-garden check on `client-walled` across Code-OSS Webview & DSH Browser RPC:
    const walledList = await dshBrowserRpc.call("nodes.list", {
      workspacePath: clientWalled.root,
      scopeMode: "unified-wizos",
    });
    assert.deepEqual(
      walledList.items.map((item) => item.id),
      ["spec-client-nda-vault"],
      "client-walled must stay 100% sealed with 0 parent or peer nodes",
    );

    // Direct `SqlIndexStore.getNode` (`WOS-85`) provenance verification on `product-a/.wikiwiz/index.sqlite`:
    const sidecar = openIndexSidecar(path.join(productA.root, ".wikiwiz", "index.sqlite"));
    try {
      const indexStore = createIndexStore(sidecar.database);
      const localFromSqlite = indexStore.getNode("spec-product-a-api");
      const inheritedFromSqlite = indexStore.getNode("D001-org-truth");
      const peerFromSqlite = indexStore.getNode("spec-product-b-ledger");

      assert.ok(localFromSqlite && inheritedFromSqlite && peerFromSqlite);
      assert.equal(localFromSqlite.provenance?.originKind, "local");
      assert.equal(localFromSqlite.provenance?.originWorkspaceId, "product-a");
      assert.equal(localFromSqlite.provenance?.originWorkspaceName, "Product A");

      assert.equal(inheritedFromSqlite.provenance?.originKind, "inherited-parent");
      assert.equal(inheritedFromSqlite.provenance?.originWorkspaceId, "org-wiki");
      assert.equal(inheritedFromSqlite.provenance?.originWorkspaceName, "Acme Org Wiki");

      assert.equal(peerFromSqlite.provenance?.originKind, "peer-workspace");
      assert.equal(peerFromSqlite.provenance?.originWorkspaceId, "product-b");
      assert.equal(peerFromSqlite.provenance?.originWorkspaceName, "Product B");
    } finally {
      sidecar.close();
    }

    // Confirm both Code-OSS Webview `nodes.get` and DSH Browser `nodes.get` expose identical provenance:
    const peerViaVscode = (
      await editorWebview.request("nodes.get", {
        workspacePath: productA.root,
        nodeId: "spec-product-b-ledger",
        scopeMode: "unified-wizos",
      })
    ).result as NodeGetResult;
    const inheritedViaDsh = await dshBrowserRpc.call("nodes.get", {
      workspacePath: productA.root,
      nodeId: "D001-org-truth",
      scopeMode: "unified-wizos",
    });
    assert.equal(peerViaVscode.originKind, "peer-workspace");
    assert.equal(peerViaVscode.originWorkspaceId, "product-b");
    assert.equal(peerViaVscode.originWorkspaceName, "Product B");
    assert.equal(inheritedViaDsh.originKind, "inherited-parent");
    assert.equal(inheritedViaDsh.originWorkspaceId, "org-wiki");
    assert.equal(inheritedViaDsh.originWorkspaceName, "Acme Org Wiki");

    // -------------------------------------------------------------------------
    // 6. Surface 3 <-> Surface 2 Seam: `wikiwiz hook pre-tool-use` across all 4
    //    external harnesses (Claude Code, Cursor, Codex, Antigravity)
    // -------------------------------------------------------------------------
    const claudeEditPayload = {
      hook_event_name: "PreToolUse",
      session_id: "claude-sess-93",
      cwd: productA.root,
      tool_name: "Edit",
      tool_input: { file_path: "src/api/handler.ts" },
    };
    const cursorEditPayload = {
      conversation_id: "cursor-conv-93",
      workspace_roots: [productA.root],
      cwd: productA.root,
      tool_name: "Edit",
      tool_input: { file_path: "src/api/handler.ts" },
    };
    const codexEditPayload = {
      thread_id: "codex-thread-93",
      turn_id: "turn-1",
      cwd: productA.root,
      tool_name: "Edit",
      tool_input: { file_path: "src/api/handler.ts" },
    };
    const antigravityEditPayload = {
      sessionId: "antigravity-sess-93",
      cwd: productA.root,
      toolName: "Edit",
      arguments: { file_path: "src/api/handler.ts" },
    };

    // Before `wikiwiz_check`: all 4 harnesses deny the guarded `src/api/handler.ts` mutation!
    const claudeDeny = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: claudeEditPayload,
    });
    assert.equal(claudeDeny.status, 0);
    const claudeDenyJson = JSON.parse(claudeDeny.stdout) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    assert.equal(claudeDenyJson.hookSpecificOutput.permissionDecision, "deny");
    assert.match(claudeDenyJson.hookSpecificOutput.permissionDecisionReason, /wikiwiz_check/u);

    const cursorDeny = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: cursorEditPayload,
    });
    assert.equal(cursorDeny.status, 0);
    const cursorDenyJson = JSON.parse(cursorDeny.stdout) as {
      permission: string;
      agent_message: string;
    };
    assert.equal(cursorDenyJson.permission, "deny");
    assert.match(cursorDenyJson.agent_message, /wikiwiz_check/u);

    const codexDeny = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: codexEditPayload,
    });
    assert.equal(codexDeny.status, 2);
    assert.equal(codexDeny.stdout, "");
    assert.match(codexDeny.stderr, /wikiwiz_check/u);

    const antigravityDeny = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: antigravityEditPayload,
    });
    assert.equal(antigravityDeny.status, 0);
    const antigravityDenyJson = JSON.parse(antigravityDeny.stdout) as {
      decision: string;
      reason: string;
    };
    assert.equal(antigravityDenyJson.decision, "deny");
    assert.match(antigravityDenyJson.reason, /wikiwiz_check/u);
    assert.match(antigravityDeny.stderr, /wikiwiz_check/u);

    // Run `wikiwiz_check` once in the spawned `wikiwiz mcp` process (`Surface 2`):
    const mcpCheckResp = await mcpClient.request("tools/call", {
      name: "wikiwiz_check",
      arguments: {
        paths: ["src/api/handler.ts"],
        plan_summary: "Preserve X-Idempotency-Key check while updating handler",
      },
      _meta: { sessionId: "mcp-sprint10-session" },
    });
    const mcpCheckText = (
      mcpCheckResp.result as { content: Array<{ text: string }>; isError?: boolean }
    ).content[0]?.text ?? "";
    assert.ok(mcpCheckText.includes("landmine-product-a-handler"));

    // Now re-run all 4 external harness hook subprocesses: every single one allows (`exit 0`)!
    for (const [label, payload] of [
      ["claude-code", claudeEditPayload],
      ["cursor", cursorEditPayload],
      ["codex", codexEditPayload],
      ["antigravity", antigravityEditPayload],
    ] as const) {
      const allowed = runHookSubprocess({
        cwd: productA.root,
        env: externalEnv,
        payload,
      });
      assert.equal(allowed.status, 0, `${label} hook should allow after MCP wikiwiz_check`);
      assert.equal(
        allowed.stdout,
        label === "antigravity" ? '{"decision":"allow"}\n' : "",
        `${label} hook allow stdout must match harness contract`,
      );
    }

    // Pre-commit check: unrelated checks keep pending edits intact.
    await mcpClient.request("tools/call", {
      name: "wikiwiz_check",
      arguments: {
        paths: ["src/auth/token.ts"],
        plan_summary: "Inspect shared auth key rotation landmine before touching auth",
      },
      _meta: { sessionId: "mcp-sprint10-session" },
    });

    const gitCommitDeny = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: {
        hook_event_name: "PreToolUse",
        session_id: "claude-sess-93",
        cwd: productA.root,
        tool_name: "Bash",
        tool_input: { command: 'git commit -m "feat: update handler"' },
      },
    });
    assert.equal(gitCommitDeny.status, 0);
    assert.equal(
      (
        JSON.parse(gitCommitDeny.stdout) as {
          hookSpecificOutput: { permissionDecision: string };
        }
      ).hookSpecificOutput.permissionDecision,
      "deny",
    );

    // Post-edit `wikiwiz_check` over `wikiwiz mcp` clears `pendingEditPaths` and unlocks `git commit`:
    await mcpClient.request("tools/call", {
      name: "wikiwiz_check",
      arguments: {
        paths: ["src/api/handler.ts"],
        plan_summary: "Verify post-edit idempotency invariant",
        changes_summary: "Updated handler with idempotency header intact",
      },
    });
    const gitCommitAllow = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: {
        hook_event_name: "PreToolUse",
        session_id: "claude-sess-93",
        cwd: productA.root,
        tool_name: "Bash",
        tool_input: { command: 'git commit -m "feat: update handler"' },
      },
    });
    assert.equal(gitCommitAllow.status, 0);
    assert.equal(gitCommitAllow.stdout, "");

    // -------------------------------------------------------------------------
    // 7. Cross-Harness Proposal Submission (`wikiwiz mcp`) -> Immediate Visibility in
    //    BOTH Code-OSS Webview `Inbox` and DSH `Inbox` -> Ratify in Code-OSS Webview ->
    //    Immediate Disk + `wikiwiz mcp` + `wikiwiz hook pre-tool-use` Enforcement
    // -------------------------------------------------------------------------
    const proposedNewLandmineMarkdown = [
      "---",
      "id: landmine-payments-webhook-hmac",
      "type: landmine",
      "status: active-truth",
      "owners: [john]",
      "scopes:",
      "  - path:src/payments/**",
      "links:",
      "  derives-from:",
      "    - spec-product-a-api",
      "---",
      "",
      "# Landmine: Verify Raw Body HMAC Before Parsing Payment Webhooks",
      "",
      "Payment endpoints under `src/payments/**` must verify the raw request buffer HMAC before `JSON.parse`.",
      "",
    ].join("\n");

    // Submit proposal + autonomous exploratory capture via `wikiwiz mcp` (`Surface 2`):
    const submitResp = await mcpClient.request("tools/call", {
      name: "proposals_submit",
      arguments: {
        operation: "create-node",
        target_node_id: "landmine-payments-webhook-hmac",
        candidate_node_type: "landmine",
        candidate_epistemic_status: "active-truth",
        target_relative_path: "wiki/landmines/landmine-payments-webhook-hmac.md",
        proposed_markdown: proposedNewLandmineMarkdown,
        rationale: "Discovered raw-body HMAC verification trap during webhook integration.",
        scopes: ["path:src/payments/**"],
        model_tier: "frontier",
      },
    });
    assert.equal(
      (submitResp.result as { isError?: boolean }).isError ?? false,
      false,
      "proposals_submit via wikiwiz mcp must succeed",
    );

    const captureResp = await mcpClient.request("tools/call", {
      name: "wikiwiz_capture",
      arguments: {
        title: "Stripe retry backoff window",
        summary: "Webhook retries arrive up to 72 hours later, so dedup keys need a 4-day TTL.",
        kind: "working-note",
        scopes: ["path:src/payments/**"],
      },
    });
    assert.equal((captureResp.result as { isError?: boolean }).isError ?? false, false);

    // Confirm immediate appearance in BOTH Code-OSS Webview `Inbox` and DSH Browser `Inbox` (0 daemon):
    const vscodeInboxResp = await editorWebview.request("proposals.list", {
      workspacePath: productA.root,
      statuses: ["pending"],
    });
    assert.equal(vscodeInboxResp.ok, true);
    const vscodePending = (vscodeInboxResp.result as ProposalsListResult).items;
    assert.equal(vscodePending.length, 1);
    const stagedInboxItem = vscodePending[0]!;
    assert.equal(stagedInboxItem.proposal.targetNodeId, "landmine-payments-webhook-hmac");
    assert.ok((stagedInboxItem.humanBrief?.whyItMatters.length ?? 0) > 0);

    const dshInbox = await dshBrowserRpc.call("proposals.list", {
      workspacePath: productA.root,
      statuses: ["pending"],
    });
    assert.equal(dshInbox.items.length, 1);
    assert.equal(dshInbox.items[0]?.proposal.proposalId, stagedInboxItem.proposal.proposalId);

    const dshCatchUp: TelemetryCatchUpResult = await dshBrowserRpc.call("telemetry.catchUp", {
      workspacePath: productA.root,
    });
    assert.equal(dshCatchUp.pendingProposals.length, 1);

    // Ratify the proposal inside the Code-OSS Webview (`Surface 4` over `postMessage`):
    const reviewResp = await editorWebview.request("proposals.review", {
      workspacePath: productA.root,
      review: {
        proposalId: stagedInboxItem.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
        reason: "Ratified in Code-OSS Webview during Sprint 10 sign-off.",
      },
    });
    assert.equal(reviewResp.ok, true, JSON.stringify(reviewResp.error));
    const reviewResult = reviewResp.result as ProposalReviewResult;
    assert.equal(reviewResult.proposal.status, "accepted");
    assert.equal(
      reviewResult.appliedRelativePath,
      "wiki/landmines/landmine-payments-webhook-hmac.md",
    );

    // Confirm `wiki/` file exists on disk immediately:
    const writtenDiskPath = productA.absolutePath(
      "wiki/landmines/landmine-payments-webhook-hmac.md",
    );
    assert.equal(fs.existsSync(writtenDiskPath), true);
    assert.match(fs.readFileSync(writtenDiskPath, "utf8"), /Verify Raw Body HMAC/u);

    // Confirm BOTH DSH Inbox and Code-OSS Inbox immediately show 0 pending items:
    const dshInboxAfter = await dshBrowserRpc.call("proposals.list", {
      workspacePath: productA.root,
      statuses: ["pending"],
    });
    assert.equal(dshInboxAfter.items.length, 0);
    const dshStatusAfter: WorkspaceStatusResult = await dshBrowserRpc.call("workspace.status", {
      workspacePath: productA.root,
    });
    assert.equal(dshStatusAfter.currentWorkspace.pendingProposalCount, 0);

    // Verify hook denies uninspected edits immediately after ratification.
    const paymentsHookDeny = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: {
        conversation_id: "cursor-payments-93",
        workspace_roots: [productA.root],
        cwd: productA.root,
        tool_name: "Edit",
        tool_input: { file_path: "src/payments/charge.ts" },
      },
    });
    assert.equal(paymentsHookDeny.status, 0);
    const paymentsDenyJson = JSON.parse(paymentsHookDeny.stdout) as {
      permission: string;
      agent_message: string;
    };
    assert.equal(paymentsDenyJson.permission, "deny");
    assert.match(paymentsDenyJson.agent_message, /landmine-payments-webhook-hmac/u);

    // Verify MCP dirty-overlay read unlocks the hook retry.
    const mcpReadRatified = await mcpClient.request("tools/call", {
      name: "node_read",
      arguments: {
        node_id: "landmine-payments-webhook-hmac",
        resolution: "L1",
      },
    });
    const mcpReadText = (
      mcpReadRatified.result as { content: Array<{ text: string }> }
    ).content[0]?.text ?? "";
    assert.match(mcpReadText, /Verify Raw Body HMAC/u);

    const paymentsHookAllow = runHookSubprocess({
      cwd: productA.root,
      env: externalEnv,
      payload: {
        conversation_id: "cursor-payments-93",
        workspace_roots: [productA.root],
        cwd: productA.root,
        tool_name: "Edit",
        tool_input: { file_path: "src/payments/charge.ts" },
      },
    });
    assert.equal(paymentsHookAllow.status, 0);
    assert.equal(paymentsHookAllow.stdout, "");
  },
);
