/**
 * React JSX Runtime Surface for the Standalone Reconciler (`D013`, `WOS-88`).
 *
 * Aliased in place of `react/jsx-runtime` and `react/jsx-dev-runtime` when `@wikiwiz/vscode` bundles
 * `webview.js`, so `jsx: "react-jsx"` compiled output (`_jsx`, `_jsxs`, `_jsxDEV`, `Fragment`) runs
 * with zero npm `react` dependency.
 *
 * Mirrors `react/jsx-dev-runtime`'s shape closely enough for the TypeScript `react-jsx` transform:
 * `jsxDEV` accepts `(type, props, key, isStaticChildren, source, self)` and forwards `type`/`props`/
 * `key`, ignoring dev-only bookkeeping.
 */

import { Fragment, jsx } from "./runtime.js";

export { Fragment, jsx };

export const jsxs = jsx;

export const jsxDEV = jsx;

const WikiWizStandaloneJsxRuntime = {
  Fragment,
  jsx,
  jsxs,
  jsxDEV,
};

export default WikiWizStandaloneJsxRuntime;
