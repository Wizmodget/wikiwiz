import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { WIKIWIZ_PACKAGE_ID, WIKIWIZ_PANEL_ID } from "../../src/contracts/index.js";
import { discoverDshVaultPaths } from "../../src/host/dsh-workspaces.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");

interface ClientBundlerModule {
  readonly ALLOWED_PLATFORM_MODULES: readonly string[];
  bundleClientEntry(opts: {
    entryFilePath: string;
    packageId: string;
    packagesRoot?: string;
  }): {
    bundleText: string;
    entryModuleId: string;
    bundledModuleIds: string[];
    externalModules: string[];
  };
  verifyLazyCjsBundle(bundleText: string, expectedPackageId: string): void;
}

async function loadBundler(): Promise<ClientBundlerModule> {
  const bundlerUrl = pathToFileURL(
    path.join(PLUGIN_ROOT, "scripts", "build-client.mjs"),
  ).href;
  return (await import(bundlerUrl)) as ClientBundlerModule;
}

describe("wikiwiz-dsh-plugin dual-face build & Lazy-CJS bundle purity", () => {
  it("emits both dist/index.js (Host ESM) and dist/client.js (Browser Lazy-CJS)", async () => {
    const { verifyLazyCjsBundle } = await loadBundler();
    const hostJsPath = path.join(PLUGIN_ROOT, "dist", "index.js");
    const clientJsPath = path.join(PLUGIN_ROOT, "dist", "client.js");
    const clientDtsPath = path.join(PLUGIN_ROOT, "dist", "client.d.ts");

    assert.ok(fs.existsSync(hostJsPath), "dist/index.js must exist");
    assert.ok(fs.existsSync(clientJsPath), "dist/client.js must exist");
    assert.ok(fs.existsSync(clientDtsPath), "dist/client.d.ts must exist");

    const hostCode = fs.readFileSync(hostJsPath, "utf8");
    assert.match(hostCode, /export\s+\*/);

    const clientCode = fs.readFileSync(clientJsPath, "utf8");
    verifyLazyCjsBundle(clientCode, WIKIWIZ_PACKAGE_ID);
    assert.ok(!clientCode.includes("@deepseek-ai/dsh-client-ui-primitives"));
  });

  it("loads dist/client.js via window.__ModuleLoader__.load with zero outer side effects and registers main before sidebar.panellist", async () => {
    const { ALLOWED_PLATFORM_MODULES } = await loadBundler();
    const clientCode = fs.readFileSync(path.join(PLUGIN_ROOT, "dist", "client.js"), "utf8");

    let registeredLoaderEntry: {
      id: string;
      factory: (req: (specifier: string) => unknown) => any;
    } | null = null;
    const styleElements: Array<{ dataset: Record<string, string>; textContent: string; removed: boolean }> = [];

    const mockDocument = {
      head: {
        appendChild(el: any) {
          styleElements.push(el);
        },
      },
      querySelector() {
        return null;
      },
      createElement(tag: string) {
        assert.equal(tag, "style");
        const styleObj = {
          dataset: {} as Record<string, string>,
          textContent: "",
          removed: false,
          remove() {
            styleObj.removed = true;
          },
        };
        return styleObj;
      },
    };

    const sandbox: Record<string, any> = {
      window: {
        __ModuleLoader__: {
          load(entry: any) {
            registeredLoaderEntry = entry;
          },
        },
      },
      document: mockDocument,
      TextEncoder,
      URL,
      console,
    };
    sandbox.globalThis = sandbox;

    vm.runInNewContext(clientCode, sandbox, { filename: "dist/client.js" });

    assert.ok(registeredLoaderEntry, "window.__ModuleLoader__.load must be called");
    const entry = registeredLoaderEntry as {
      id: string;
      factory: (req: (specifier: string) => unknown) => any;
    };
    assert.equal(entry.id, WIKIWIZ_PACKAGE_ID);

    // Zero style side effects during script evaluation
    assert.equal(styleElements.length, 0);

    const requiredSpecifiers: string[] = [];
    const pluginExports = entry.factory((specifier: string) => {
      requiredSpecifiers.push(specifier);
      if (specifier === "react") return React;
      if (specifier === "react/jsx-runtime") return jsxRuntime;
      throw new Error(`Unexpected platform require: ${specifier}`);
    });

    // Zero style side effects during factory materialization prior to apply(ctx)
    assert.equal(styleElements.length, 0);
    for (const spec of requiredSpecifiers) {
      assert.ok(
        (ALLOWED_PLATFORM_MODULES as readonly string[]).includes(spec),
        `Required specifier "${spec}" must belong to ALLOWED_PLATFORM_MODULES`,
      );
    }

    assert.deepEqual([...pluginExports.inject], [
      "connection",
      "locale",
      "layout",
      "slots",
    ]);

    const registrationOrder: string[] = [];
    const registeredSlotSpecs: any[] = [];
    let localeDisposed = false;
    let selectedPanel: string | null = WIKIWIZ_PANEL_ID;

    const disposePlugin = pluginExports.apply({
      effect(setup: () => () => void) {
        return setup();
      },
      locale: {
        register(ns: string, dicts: Record<string, unknown>) {
          assert.equal(ns, "wikiwiz");
          assert.ok("en" in dicts && "zh" in dicts);
          return () => {
            localeDisposed = true;
          };
        },
        bind() {
          return (key: string) => (key === "sidebarLabel" ? "WikiWiz" : key);
        },
        translate(_ns: string, key: string) {
          return key;
        },
        resolveText(txt: string) {
          return txt;
        },
        getSnapshot() {
          return { active: "en", locales: [{ id: "en", label: "English" }], revision: 0 };
        },
        subscribe() {
          return () => {};
        },
      },
      layout: {
        selectPanel(nextPanel: string | null) {
          selectedPanel = nextPanel;
        },
        panelInfo: {
          getSnapshot() {
            return { activePanelId: selectedPanel };
          },
          subscribe() {
            return () => {};
          },
        },
      },
      slots: {
        inject(slotName: string, setup: () => () => void) {
          registrationOrder.push(`inject:${slotName}`);
          return setup();
        },
        register(spec: any, component: unknown) {
          assert.equal(typeof component, "function");
          registrationOrder.push(`register:${spec.name}:${spec.key ?? spec.id}`);
          registeredSlotSpecs.push(spec);
          return () => {};
        },
      },
    });

    // `style` injected inside apply(ctx) via `@wikiwiz/ui/shell`
    assert.equal(styleElements.length, 1);
    assert.equal(styleElements[0]!.dataset.plugin, "@wikiwiz/ui");

    // CRITICAL ORDERING INVARIANT: `main` (`key: "wikiwiz"`) MUST register BEFORE `sidebar.panellist` (`id: "wikiwiz"`)
    const mainIdx = registrationOrder.indexOf("register:main:wikiwiz");
    const sidebarIdx = registrationOrder.indexOf("register:sidebar.panellist:wikiwiz");
    assert.ok(mainIdx >= 0, "main slot must be registered");
    assert.ok(sidebarIdx > mainIdx, "sidebar.panellist must register strictly after main");

    const sidebarSpec = registeredSlotSpecs.find((s) => s.name === "sidebar.panellist");
    assert.equal(sidebarSpec.id, WIKIWIZ_PANEL_ID);
    assert.equal(sidebarSpec.order, 20);
    assert.equal(sidebarSpec.label(), "WikiWiz");

    // Disposal cleans up style element, locale registration, and resets active panel
    disposePlugin();
    assert.equal(styleElements[0]!.removed, true);
    assert.equal(localeDisposed, true);
    assert.equal(selectedPanel, null);

    // Optional Cordis `ctx.inject(["shortcuts"], ...)` registers `wikiwiz.openSearch` when present
    let registeredShortcut: any = null;
    let shortcutDisposed = false;
    const disposeWithShortcuts = pluginExports.apply({
      effect(setup: () => () => void) {
        return setup();
      },
      inject(deps: readonly string[], callback: (subCtx: any) => (() => void) | void) {
        assert.deepEqual([...deps], ["shortcuts"]);
        const innerDispose = callback({
          effect(setup: () => () => void) {
            return setup();
          },
          shortcuts: {
            runtime: "web",
            platform: "macos",
            register(cmd: any) {
              registeredShortcut = cmd;
              return () => {
                shortcutDisposed = true;
              };
            },
          },
        });
        return () => {
          innerDispose?.();
        };
      },
      locale: {
        register() {
          return () => {};
        },
        bind() {
          return (key: string) =>
            key === "openSearchCommandLabel" ? "Search WikiWiz" : key;
        },
        translate(_ns: string, key: string) {
          return key;
        },
        resolveText(txt: string) {
          return txt;
        },
        getSnapshot() {
          return { active: "en", locales: [{ id: "en", label: "English" }], revision: 0 };
        },
        subscribe() {
          return () => {};
        },
      },
      layout: {
        selectPanel() {},
      },
      slots: {
        inject(_slotName: string, setup: () => () => void) {
          return setup();
        },
        register() {
          return () => {};
        },
      },
    });
    assert.ok(registeredShortcut, "expected wikiwiz.openSearch command to register via ctx.inject");
    assert.equal(registeredShortcut.id, "wikiwiz.openSearch");
    assert.equal(registeredShortcut.label(), "Search WikiWiz");
    assert.equal("web:linux" in registeredShortcut.defaults, false);
    disposeWithShortcuts();
    assert.equal(shortcutDisposed, true);
  });

  it("rejects @deepseek-ai/dsh-client-ui-primitives, node:* builtins, and unknown externals at build time", async () => {
    const { bundleClientEntry } = await loadBundler();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-bundler-guard-"));
    try {
      const uiPrimitivesEntry = path.join(tmpDir, "bad-ui-primitives.tsx");
      fs.writeFileSync(
        uiPrimitivesEntry,
        `import { Button } from "@deepseek-ai/dsh-client-ui-primitives";\nexport const X = Button;\n`,
        "utf8",
      );
      assert.throws(
        () =>
          bundleClientEntry({
            entryFilePath: uiPrimitivesEntry,
            packageId: WIKIWIZ_PACKAGE_ID,
          }),
        /forbidden DSH UI module import "@deepseek-ai\/dsh-client-ui-primitives"/,
      );

      const nodeBuiltinEntry = path.join(tmpDir, "bad-node-fs.ts");
      fs.writeFileSync(
        nodeBuiltinEntry,
        `import fs from "node:fs";\nexport const y = fs.existsSync(".");\n`,
        "utf8",
      );
      assert.throws(
        () =>
          bundleClientEntry({
            entryFilePath: nodeBuiltinEntry,
            packageId: WIKIWIZ_PACKAGE_ID,
          }),
        /forbidden Node built-in import "node:fs"/,
      );

      const unknownPkgEntry = path.join(tmpDir, "bad-external.ts");
      fs.writeFileSync(
        unknownPkgEntry,
        `import something from "left-pad";\nexport const z = something;\n`,
        "utf8",
      );
      assert.throws(
        () =>
          bundleClientEntry({
            entryFilePath: unknownPkgEntry,
            packageId: WIKIWIZ_PACKAGE_ID,
          }),
        /disallowed external module "left-pad"/,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits standalone zero-npm-dependency dist/host-bundle.js and auto-discovers DSH workspace vaults", async () => {
    const hostBundlePath = path.join(PLUGIN_ROOT, "dist", "host-bundle.js");
    assert.ok(fs.existsSync(hostBundlePath), "dist/host-bundle.js must exist");
    const hostBundleCode = fs.readFileSync(hostBundlePath, "utf8");
    assert.ok(
      !hostBundleCode.includes('from "@wikiwiz/core"') &&
        !hostBundleCode.includes('require("@wikiwiz/core")'),
      "dist/host-bundle.js must inline @wikiwiz/core with zero workspace:* runtime dependencies",
    );

    const importedHost = (await import(pathToFileURL(hostBundlePath).href)) as {
      name: string;
      inject: readonly string[];
      apply: (ctx: Record<string, unknown>) => () => void;
    };
    assert.equal(importedHost.name, "wikiwiz");
    assert.deepEqual([...importedHost.inject], ["tools", "skills"]);

    // Verify DSH workspace.json vault auto-discovery ordering and filtering
    const tmpDshHome = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-dsh-home-"));
    try {
      const vaultOlder = path.join(tmpDshHome, "vault-older");
      const vaultNewer = path.join(tmpDshHome, "vault-newer");
      const plainFolder = path.join(tmpDshHome, "plain-folder");
      fs.mkdirSync(path.join(vaultOlder, ".wikiwiz"), { recursive: true });
      fs.mkdirSync(path.join(vaultNewer, ".wikiwiz"), { recursive: true });
      fs.mkdirSync(plainFolder, { recursive: true });
      fs.writeFileSync(path.join(vaultOlder, ".wikiwiz", "config.yaml"), "schema_version: '0.1.0'\n");
      fs.writeFileSync(path.join(vaultNewer, ".wikiwiz", "config.yaml"), "schema_version: '0.1.0'\n");

      fs.mkdirSync(path.join(tmpDshHome, "storages"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDshHome, "storages", "workspace.json"),
        JSON.stringify({
          unit: { name: "workspace", version: 2 },
          tables: {
            workspaces: {
              ws1: { path: vaultOlder, updatedAt: "2026-11-20T00:00:00.000Z" },
              ws2: { path: plainFolder, updatedAt: "2026-11-28T00:00:00.000Z" },
              ws3: { path: vaultNewer, updatedAt: "2026-11-27T16:00:00.000Z" },
            },
          },
        }),
      );

      assert.deepEqual(discoverDshVaultPaths(tmpDshHome), [
        fs.realpathSync(vaultNewer),
        fs.realpathSync(vaultOlder),
      ].map((p) => path.resolve(p)));
    } finally {
      fs.rmSync(tmpDshHome, { recursive: true, force: true });
    }
  });
});
