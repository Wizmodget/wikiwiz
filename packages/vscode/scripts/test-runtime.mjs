#!/usr/bin/env node
/**
 * Offline Test Module Runtime Hook (`node --import ./scripts/test-runtime.mjs --test ...`).
 *
 * Two things `node --test` cannot do on its own in this repository, both solved here without any new
 * npm dependency (`D013` `zero_new_npm_runtime_dependencies`):
 *
 * 1. **`vscode` does not exist on disk.** The extension host injects it, so the package declares the
 *    API structurally in `src/vscode-ambient.d.ts`. This hook supplies the matching runtime module,
 *    backed by `globalThis.__WIKIWIZ_VSCODE_API__` so each test file installs its own deterministic
 *    mock (`test/helpers/mock-vscode.ts`) and then imports the real `src/extension.ts`.
 * 2. **`react` does not exist on disk.** Any module under `@wikiwiz/ui` that renders imports the bare
 *    specifiers, which the Webview bundler aliases onto `@wikiwiz/ui/standalone/*`. The same alias is
 *    applied here so a test can load UI code with the exact renderer that ships in `dist/webview.js`.
 *
 * The `vscode` shim exports live `let` bindings: `activate()` runs after the test installs its mock,
 * and ES module namespace access (`vscode.window`) always reads the current value.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagesRoot = path.resolve(packageRoot, "..");

const VSCODE_VIRTUAL_URL = "wikiwiz-vscode-test:vscode";

/**
 * Mirrors the ambient `declare module "vscode"` surface used by `@wikiwiz/vscode`. Every binding is a
 * live `let` so `__install()` can repoint them at a later mock without re-importing the module.
 */
const VSCODE_SHIM_SOURCE = `
export let window;
export let workspace;
export let commands;
export let env;
export let lm;
export let Uri;
export let EventEmitter;
export let ColorThemeKind;
export let ViewColumn;
export let LanguageModelChatMessage;
export let LanguageModelTextPart;
export let CancellationTokenSource;
export let __installed = false;

/** Points every binding at one mock API object (see test/helpers/mock-vscode.ts). */
export function __install(api) {
  if (!api) {
    throw new Error("wikiwiz test-runtime: __install(api) requires a mock vscode API object");
  }
  window = api.window;
  workspace = api.workspace;
  commands = api.commands;
  env = api.env;
  lm = api.lm;
  Uri = api.Uri;
  EventEmitter = api.EventEmitter;
  ColorThemeKind = api.ColorThemeKind;
  ViewColumn = api.ViewColumn;
  LanguageModelChatMessage = api.LanguageModelChatMessage;
  LanguageModelTextPart = api.LanguageModelTextPart;
  CancellationTokenSource = api.CancellationTokenSource;
  __installed = true;
  return api;
}

// Auto-install when a test set the global before importing (the same contract the bundled
// dist/extension.cjs shim uses, where require("vscode") resolves to the global).
if (globalThis.__WIKIWIZ_VSCODE_API__) {
  __install(globalThis.__WIKIWIZ_VSCODE_API__);
}

export default { __install };
`;

/**
 * Resolves the compiled standalone reconciler used for the React aliases.
 *
 * `tsc -b` emits `dist/standalone/*.js`; `tsc -p tsconfig.test.json` in `@wikiwiz/ui` emits
 * `dist/__tests__/src/standalone/*.js`. Either is the real reconciler, never a fake hook dispatcher.
 */
function resolveUiStandaloneModule(basename) {
  const candidates = [
    path.join(packagesRoot, "ui", "dist", "standalone", basename),
    path.join(packagesRoot, "ui", "dist", "__tests__", "src", "standalone", basename),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  throw new Error(
    `test-runtime: could not locate the compiled @wikiwiz/ui standalone module "${basename}". ` +
      `Run "pnpm --filter @wikiwiz/ui build" first. Looked in:\n  ${candidates.join("\n  ")}`,
  );
}

const REACT_ALIASES = new Map([
  ["react", () => resolveUiStandaloneModule("react.js")],
  ["react/jsx-runtime", () => resolveUiStandaloneModule("jsx-runtime.js")],
  ["react/jsx-dev-runtime", () => resolveUiStandaloneModule("jsx-runtime.js")],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") {
      return { shortCircuit: true, url: VSCODE_VIRTUAL_URL };
    }
    const reactAlias = REACT_ALIASES.get(specifier);
    if (reactAlias !== undefined) {
      return { shortCircuit: true, url: reactAlias() };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === VSCODE_VIRTUAL_URL) {
      return {
        shortCircuit: true,
        format: "module",
        source: VSCODE_SHIM_SOURCE,
      };
    }
    return nextLoad(url, context);
  },
});
