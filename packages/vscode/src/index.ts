/**
 * Public Barrel for `@wikiwiz/vscode` (`packages/vscode/src/index.ts`, `D013`).
 *
 * | Import                                             | Contents                                                             |
 * | -------------------------------------------------- | -------------------------------------------------------------------- |
 * | `@wikiwiz/vscode`                                   | contracts, `activate`/`deactivate`, `vscode.lm` adapter, Webview HTML |
 * | `@wikiwiz/vscode/contracts`                         | browser-safe view/command IDs, `ww:*` envelopes, CSP helpers          |
 * | `dist/extension.cjs` (the `.vsix` `main`)           | bundled host face (`activate` + `deactivate`)                        |
 * | `dist/webview.js` (Webview `script` src)            | bundled browser face (`mountStandaloneWikiWeb` + postMessage RPC)    |
 *
 * The browser face never imports this barrel: it is bundled from `./webview/main.ts` with `react`
 * aliased onto `@wikiwiz/ui/standalone/*`, so the Webview stays free of Node built-ins and of the
 * `vscode` module while sharing the exact same `./contracts.ts` envelopes.
 */

export * from "./contracts.js";
export * from "./extension.js";
export * from "./llm.js";
export * from "./rpc-bridge.js";
export * from "./rpc-worker.js";
export * from "./webview-html.js";
