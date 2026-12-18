/**
 * Bundled Artifact Tests (`D013`, `WOS-91`).
 *
 * The `.vsix` ships two files, so both are tested as artifacts rather than as sources:
 *
 * - `dist/extension.cjs` is `require`d exactly as Code-OSS loads it, with only a stubbed
 *   `vscode` module on the resolution path, and then driven through a real `workspace.status` RPC.
 *   That proves the packaged CommonJS entry exposes `activate`/`deactivate`, resolves its own modules,
 *   and reaches the runtime without a single `node_modules` lookup for `@wikiwiz/*`.
 * - `dist/webview.js` is audited for the sandbox contract: one strict-mode IIFE, no ESM, no `require`,
 *   no `node:` specifier, no network primitive, and the two mount symbols it must expose.
 */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  MockUri,
  createMockVscode,
  installMockVscode,
  type MockVscode,
} from "./helpers/mock-vscode.js";
import { createVaultFixture, type VaultFixture } from "./helpers/vault-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");
const extensionBundlePath = path.join(pkgRoot, "dist/extension.cjs");
const webviewBundlePath = path.join(pkgRoot, "dist/webview.js");

interface BuildScriptModule {
  verifyExtensionBundle(bundleText: string): void;
  verifyWebviewBundle(bundleText: string): void;
  WEBVIEW_REACT_ALIASES: Map<string, string>;
  HOST_ALLOWED_EXTERNALS: Set<string>;
}

async function loadBuildScripts(): Promise<{
  extension: BuildScriptModule;
  webview: BuildScriptModule;
}> {
  const extensionUrl = pathToFileURL(path.join(pkgRoot, "scripts/build-extension.mjs")).href;
  const webviewUrl = pathToFileURL(path.join(pkgRoot, "scripts/build-webview.mjs")).href;
  return {
    extension: (await import(extensionUrl)) as unknown as BuildScriptModule,
    webview: (await import(webviewUrl)) as unknown as BuildScriptModule,
  };
}

function createExtensionContext(): Record<string, unknown> {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), "wos-91-bundle-storage-"));
  const memento = (): Record<string, unknown> => {
    const store = new Map<string, unknown>();
    return {
      keys: () => [...store.keys()],
      get: (key: string) => store.get(key),
      update: async (key: string, value: unknown) => {
        store.set(key, value);
      },
    };
  };
  return {
    subscriptions: [],
    extensionUri: MockUri.file(pkgRoot),
    extensionPath: pkgRoot,
    workspaceState: memento(),
    globalState: memento(),
    storageUri: MockUri.file(storage),
  };
}

/**
 * Materializes `dist/extension.cjs` beside a `node_modules/vscode` shim so the CommonJS bundle's own
 * `require("vscode")` resolves through Node's ordinary algorithm, exactly like the extension host.
 */
function stageExtensionBundle(mock: MockVscode): {
  readonly entry: string;
  readonly cleanup: () => void;
} {
  installMockVscode(mock);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos-91-bundle-"));
  const shimDir = path.join(root, "node_modules", "vscode");
  fs.mkdirSync(shimDir, { recursive: true });
  fs.writeFileSync(
    path.join(shimDir, "package.json"),
    `${JSON.stringify({ name: "vscode", version: "0.0.0", main: "index.cjs" }, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(shimDir, "index.cjs"),
    [
      '"use strict";',
      "// The test harness publishes the mock before requiring the bundle.",
      "module.exports = globalThis.__WIKIWIZ_VSCODE_API__;",
      "",
    ].join("\n"),
    "utf8",
  );
  const entry = path.join(root, "extension.cjs");
  fs.copyFileSync(extensionBundlePath, entry);
  return {
    entry,
    cleanup(): void {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("dist/extension.cjs passes the zero-external CommonJS verifier", async () => {
  const build = await loadBuildScripts();
  const bundleText = fs.readFileSync(extensionBundlePath, "utf8");
  build.extension.verifyExtensionBundle(bundleText);

  assert.equal(/^\s*import\s/mu.test(bundleText), false);
  assert.equal(/^\s*export\s/mu.test(bundleText), false);
  const requires = [...bundleText.matchAll(/\brequire\("([^"]+)"\)/gu)].map((match) => match[1]);
  for (const specifier of requires) {
    assert.ok(
      specifier?.startsWith("node:") === true || specifier === "vscode",
      `unexpected external require: ${specifier}`,
    );
  }
  assert.ok(bundleText.includes("module.exports = __localRequire("));
  for (const symbol of ["activate", "deactivate"]) {
    assert.ok(bundleText.includes(symbol), `bundle must export ${symbol}`);
  }
});

test("the packaged CommonJS bundle activates and serves workspace.status", async (t) => {
  const fixture: VaultFixture = createVaultFixture({
    workspaceId: "wos-91-bundle",
    name: "WOS-91 Bundle Fixture",
  });
  const mock = createMockVscode({ workspaceRoots: [fixture.root] });
  const staged = stageExtensionBundle(mock);
  t.after(() => {
    staged.cleanup();
    fixture.cleanup();
  });

  const nodeRequire = createRequire(staged.entry);
  (nodeRequire("vscode") as { __install?: (api: Record<string, unknown>) => void }).__install?.(
    mock.api,
  );
  const bundle = nodeRequire(staged.entry) as {
    activate(context: unknown): {
      workspaceRoot: string | null;
      openPanel(intent?: unknown): unknown;
      dispose(): void;
    };
    deactivate(): void;
  };
  assert.equal(typeof bundle.activate, "function");
  assert.equal(typeof bundle.deactivate, "function");

  const runtime = bundle.activate(createExtensionContext());
  t.after(() => runtime.dispose());
  assert.equal(runtime.workspaceRoot, fixture.root);

  const panel = runtime.openPanel({ kind: "workspace" });
  assert.ok(panel);
  const webview = mock.panel()?.webview;
  assert.ok(webview);
  assert.ok(webview.html.includes("/dist/webview.js"));
  assert.ok(webview.html.includes("default-src 'none'"));

  const response = await webview.request("workspace.status");
  assert.equal(response.ok, true, JSON.stringify(response.error));
  const current = (response.result as { currentWorkspace: { workspaceId: string; nodeCount: number } })
    .currentWorkspace;
  assert.equal(current.workspaceId, "wos-91-bundle");
  assert.ok(current.nodeCount > 0);

  bundle.deactivate();
});

test("dist/webview.js is a self-contained IIFE with zero network or Node surface", async () => {
  const build = await loadBuildScripts();
  const bundleText = fs.readFileSync(webviewBundlePath, "utf8");
  build.webview.verifyWebviewBundle(bundleText);

  assert.ok(bundleText.startsWith("/**"));
  assert.ok(bundleText.trimEnd().endsWith("})();"));
  // Doc comments legitimately *mention* `node:crypto`, `WebSocket`, and `__ModuleLoader__` (explaining
  // what the bundle must not do), so executable constructs are audited by the AST verifier above
  // rather than by raw text. Only structure is asserted here.
  assert.equal(/^\s*(?:import|export)\s/mu.test(bundleText), false);
  assert.equal(/\brequire\s*\(/u.test(bundleText), false);
  assert.equal(/\bimport\s*\(/u.test(bundleText), false);
  assert.equal(
    bundleText.includes("function __externalRequire("),
    true,
    "the external require guard must be present",
  );
  assert.equal(
    /__externalRequire\("[^"]+"\)/u.test(bundleText),
    false,
    "no module may actually reach an external require (zero externals)",
  );

  for (const symbol of [
    "mountStandaloneWikiWeb",
    "createPostMessageRpcClient",
    "acquireVsCodeApi",
    "ww:ready",
    "ww:rpc-request",
    "ww:rpc-response",
  ]) {
    assert.ok(bundleText.includes(symbol), `webview bundle must contain ${symbol}`);
  }

  // The React aliases are real: the bundle carries the standalone reconciler, so a `react` import
  // never survived as a module reference (doc comments may still *mention* one).
  assert.ok(bundleText.includes("WIKIWIZ_ELEMENT_TYPE"));
  assert.ok(bundleText.includes("createStandaloneRoot"));
  assert.ok(
    bundleText.includes('__localRequire("ui/src/standalone/react.ts")'),
    "the react alias must resolve to @wikiwiz/ui's own reconciler",
  );
  assert.ok(bundleText.includes('__localRequire("ui/src/standalone/jsx-runtime.ts")'));
});

test("the extension bundle rejects a smuggled npm dependency", async () => {
  const build = await loadBuildScripts();
  let failed = false;
  try {
    build.extension.verifyExtensionBundle(
      `${fs.readFileSync(extensionBundlePath, "utf8")}\nconst sneaky = require("@vscode/vsce");\n`,
    );
  } catch (error) {
    failed = true;
    assert.match(String(error), /non-builtin, non-vscode require/u);
  }
  assert.equal(failed, true);
});

test("WOS-95: dist/extension.cjs rejects static node:sqlite externals and activates via stdio worker when node:sqlite is absent", async (t) => {
  const build = await loadBuildScripts();
  const bundleText = fs.readFileSync(extensionBundlePath, "utf8");
  assert.equal(
    bundleText.includes('__externalRequire("node:sqlite")'),
    false,
    "dist/extension.cjs must not statically require node:sqlite at bundle evaluation time",
  );
  assert.throws(
    () =>
      build.extension.verifyExtensionBundle(
        `${bundleText}\nconst sqlite = __externalRequire("node:sqlite");\n`,
      ),
    /node:sqlite/u,
  );

  const fixture: VaultFixture = createVaultFixture({
    workspaceId: "wos-95-fallback",
    name: "WOS-95 Fallback Fixture",
  });
  const mock = createMockVscode({ workspaceRoots: [fixture.root] });
  const staged = stageExtensionBundle(mock);
  // Copy extension.cjs into a bare directory with NO node_modules/vscode beside it to prove
  // `--wikiwiz-rpc-worker` never resolves `vscode` when spawned under plain Node >= 22.5.
  const workerOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos-95-worker-only-"));
  const workerOnlyScript = path.join(workerOnlyDir, "extension.cjs");
  fs.copyFileSync(extensionBundlePath, workerOnlyScript);
  t.after(() => {
    staged.cleanup();
    fixture.cleanup();
    fs.rmSync(workerOnlyDir, { recursive: true, force: true });
  });

  const moduleInternal = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const originalLoad = moduleInternal._load;
  moduleInternal._load = function blockedSqliteLoad(
    request: string,
    parent: unknown,
    isMain: boolean,
  ): unknown {
    if (request === "node:sqlite" || request === "sqlite") {
      const error = new Error("No such built-in module: node:sqlite") as NodeJS.ErrnoException;
      error.code = "ERR_UNKNOWN_BUILTIN_MODULE";
      throw error;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  let runtime: {
    workspaceRoot: string | null;
    hostBackendMode: string;
    openPanel(intent?: unknown): unknown;
    dispose(): void;
  } | null = null;
  try {
    const nodeRequire = createRequire(staged.entry);
    (nodeRequire("vscode") as { __install?: (api: Record<string, unknown>) => void }).__install?.(
      mock.api,
    );
    const bundle = nodeRequire(staged.entry) as {
      activate(
        context: unknown,
        options?: Record<string, unknown>,
      ): {
        workspaceRoot: string | null;
        hostBackendMode: string;
        openPanel(intent?: unknown): unknown;
        dispose(): void;
      };
      deactivate(): void;
    };

    runtime = bundle.activate(createExtensionContext(), {
      skipLlmProbe: true,
      workerScriptPath: workerOnlyScript,
    });
    assert.equal(runtime.workspaceRoot, fixture.root);
    assert.equal(runtime.hostBackendMode, "stdio-worker");

    const panel = runtime.openPanel({ kind: "workspace" });
    assert.ok(panel);
    const webview = mock.panel()?.webview;
    assert.ok(webview);

    const status = await webview.request("workspace.status");
    assert.equal(status.ok, true, JSON.stringify(status.error));
    const current = (status.result as { currentWorkspace: { workspaceId: string; nodeCount: number } })
      .currentWorkspace;
    assert.equal(current.workspaceId, "wos-95-fallback");
    assert.ok(current.nodeCount > 0);

    const listed = await webview.request("nodes.list", { limit: 50 });
    assert.equal(listed.ok, true, JSON.stringify(listed.error));
    const items = (listed.result as { items: Array<{ id: string }> }).items;
    assert.ok(items.some((item) => item.id === "principle-context-first"));

    const fetched = await webview.request("nodes.get", {
      nodeId: "principle-context-first",
      resolution: "L1",
    });
    assert.equal(fetched.ok, true, JSON.stringify(fetched.error));
    assert.equal((fetched.result as { node: { status: string } }).node.status, "active-truth");

    // Structured WikiWizHostError codes survive the stdio boundary without collapsing to 500.
    const missing = await webview.request("proposals.review", {
      review: { proposalId: "does-not-exist", decision: "accept", reviewer: "wos-95" },
    });
    assert.equal(missing.ok, false);
    assert.ok(
      missing.error?.code === "NOT_FOUND" || missing.error?.code === "VALIDATION_ERROR",
      `expected structured error code, saw ${missing.error?.code}`,
    );

    bundle.deactivate();
    runtime = null;
  } finally {
    try {
      runtime?.dispose();
    } finally {
      moduleInternal._load = originalLoad;
    }
  }
});

test("WOS-95: degrades calmly with typed UNIMPLEMENTED when node:sqlite and Node >= 22.16 are both unavailable", async (t) => {
  const fixture: VaultFixture = createVaultFixture({
    workspaceId: "wos-95-unavailable",
    name: "WOS-95 Unavailable Fixture",
  });
  const mock = createMockVscode({ workspaceRoots: [fixture.root] });
  const staged = stageExtensionBundle(mock);
  t.after(() => {
    staged.cleanup();
    fixture.cleanup();
  });

  const moduleInternal = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const originalLoad = moduleInternal._load;
  moduleInternal._load = function blockedSqliteLoad(
    request: string,
    parent: unknown,
    isMain: boolean,
  ): unknown {
    if (request === "node:sqlite" || request === "sqlite") {
      const error = new Error("No such built-in module: node:sqlite") as NodeJS.ErrnoException;
      error.code = "ERR_UNKNOWN_BUILTIN_MODULE";
      throw error;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  let runtime: {
    hostBackendMode: string;
    openPanel(intent?: unknown): unknown;
    dispose(): void;
  } | null = null;
  try {
    const nodeRequire = createRequire(staged.entry);
    (nodeRequire("vscode") as { __install?: (api: Record<string, unknown>) => void }).__install?.(
      mock.api,
    );
    const bundle = nodeRequire(staged.entry) as {
      activate(
        context: unknown,
        options?: Record<string, unknown>,
      ): {
        hostBackendMode: string;
        openPanel(intent?: unknown): unknown;
        dispose(): void;
      };
      deactivate(): void;
    };

    const seenWarningActions: string[] = [];
    const mockWindow = mock.api.window as {
      showWarningMessage: (message: string, ...items: string[]) => Promise<string | undefined>;
    };
    const originalShowWarning = mockWindow.showWarningMessage;
    mockWindow.showWarningMessage = async (message: string, ...items: string[]) => {
      seenWarningActions.push(...items);
      await originalShowWarning(message);
      return "Download Node.js";
    };

    runtime = bundle.activate(createExtensionContext(), {
      skipLlmProbe: true,
      nodeBin: "/nonexistent/wikiwiz-node-20",
      disableNodePathDiscovery: true,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runtime.hostBackendMode, "unavailable");
    assert.ok(
      mock.infoMessages.some(
        (message) =>
          message.includes("22.16.0") &&
          message.includes("FTS5") &&
          message.includes("https://nodejs.org/en/download") &&
          message.includes("wikiwiz.nodePath"),
      ),
      `expected actionable Node >= 22.16.0 warning, saw ${JSON.stringify(mock.infoMessages)}`,
    );
    assert.deepEqual(seenWarningActions, ["Download Node.js", "Open Settings"]);
    assert.ok(mock.openedExternalUrls.includes("https://nodejs.org/en/download"));

    const panel = runtime.openPanel({ kind: "workspace" });
    assert.ok(panel);
    const webview = mock.panel()?.webview;
    assert.ok(webview);

    const status = await webview.request("workspace.status");
    assert.equal(status.ok, false);
    assert.equal(status.error?.code, "UNIMPLEMENTED");
    assert.match(status.error?.message ?? "", /22\.16\.0/u);
    assert.match(status.error?.message ?? "", /FTS5/u);
    assert.match(status.error?.message ?? "", /https:\/\/nodejs\.org\/en\/download/u);
    assert.match(status.error?.message ?? "", /wikiwiz\.nodePath/u);

    bundle.deactivate();
    runtime = null;
  } finally {
    try {
      runtime?.dispose();
    } finally {
      moduleInternal._load = originalLoad;
    }
  }
});
