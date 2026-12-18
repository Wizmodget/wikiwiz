/**
 * Code-OSS Extension Host Entry (`packages/vscode/src/main.ts`, `WOS-91`).
 *
 * The single entry `scripts/build-extension.mjs` bundles into `dist/extension.cjs`, which is what the
 * packaged `extension/package.json` `main` field points at. It exposes exactly the two lifecycle
 * symbols the Code-OSS extension host looks for on the module.
 *
 * `activate` is synchronous: resolving the workspace folders, building the host service, and
 * registering the Activity Bar provider + 4 commands is all the editor needs before the first paint,
 * and the one genuinely asynchronous step (`vscode.lm` availability probe) is deliberately fired in
 * the background so a slow Copilot startup never delays the sidebar.
 */

export { activate, deactivate } from "./extension.js";
export type {
  ActivateWikiWizExtensionOptions,
  WikiWizExtensionRuntime,
  WikiWizFocusIntent,
  WikiWizWorkspaceRoots,
} from "./extension.js";
