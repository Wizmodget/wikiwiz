/**
 * React-Compatible Module Surface for the Standalone Reconciler (`D013`, `WOS-88`).
 *
 * `@wikiwiz/vscode` aliases the bare `react` specifier to **this module** when bundling
 * `webview.js`, so every view under `packages/ui/src/views/**` — which is written against ordinary
 * React hooks — runs unchanged with zero npm `react` dependency and strict `default-src 'none'` CSP.
 *
 * The alias table a harness needs is exactly:
 *
 * | Bundler specifier          | Replace with                          |
 * | -------------------------- | ------------------------------------- |
 * | `react`                    | `@wikiwiz/ui/standalone/react.js`     |
 * | `react/jsx-runtime`        | `@wikiwiz/ui/standalone/jsx-runtime.js` |
 * | `react/jsx-dev-runtime`    | `@wikiwiz/ui/standalone/jsx-runtime.js` |
 *
 * Deliberately **no** view imports here: the alias must resolve before any component module loads,
 * otherwise the `react` ↔ `standalone-dom` edge becomes circular and class declarations hit their
 * temporal dead zone.
 */

export {
  Children,
  Component,
  Fragment,
  WIKIWIZ_CONTEXT_TYPE,
  WIKIWIZ_ELEMENT_TYPE,
  WIKIWIZ_FORWARD_REF_TYPE,
  WIKIWIZ_FRAGMENT_TYPE,
  WIKIWIZ_MEMO_TYPE,
  cloneElement,
  createContext,
  createElement,
  forwardRef,
  isValidElement,
  jsx,
  jsxDEV,
  jsxs,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "./runtime.js";

import {
  Children,
  Component,
  Fragment,
  cloneElement,
  createContext,
  createElement,
  forwardRef,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "./runtime.js";

/**
 * React-compatible default export (matches `import React from "react"` consumers).
 */
const WikiWizStandaloneReact = {
  Fragment,
  Component,
  Children,
  createElement,
  cloneElement,
  isValidElement,
  useState,
  useReducer,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
  useId,
  useSyncExternalStore,
  createContext,
  useContext,
  memo,
  forwardRef,
};

export default WikiWizStandaloneReact;
