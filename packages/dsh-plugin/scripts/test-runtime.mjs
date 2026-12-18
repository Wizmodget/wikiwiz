/**
 * Offline Test Module Runtime Hook (`node --import ./scripts/test-runtime.mjs --test ...`).
 *
 * Supplies deterministic, zero-network shims for the DSH browser shell's `PLATFORM_MODULES`
 * (`react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, `@deepseek-ai/cordis`, `zod`)
 * when running `node --test` offline inside `./Scripts/verify.sh`.
 *
 * In the live DeepSeek Harness Web/Desktop GUI, `window.__ModuleLoader__` resolves these
 * specifiers against the real browser shell `PLATFORM_MODULES` table.
 */

import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";

// Keep offline tests hermetic from the developer's live `~/.wikiwiz/registry.json` (`D012`)
// and live Linear credentials (`D013` `verify_gate_offline: true`).
delete process.env.LINEAR_API_KEY;
if (!process.env.WIKIWIZ_HOME || process.env.WIKIWIZ_HOME.trim().length === 0) {
  const isolatedWikiWizHome = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-dsh-test-home-"));
  process.env.WIKIWIZ_HOME = isolatedWikiWizHome;
  process.once("exit", () => {
    try {
      fs.rmSync(isolatedWikiWizHome, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  });
}

const VIRTUAL_PREFIX = "wikiwiz-platform:";

const REACT_SHIM_SOURCE = `
const REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
const REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
const REACT_CONTEXT_TYPE = Symbol.for("react.context");

let activeDispatcher = null;

export function __withHookDispatcher(dispatcher, renderFn) {
  const prev = activeDispatcher;
  activeDispatcher = dispatcher;
  try {
    return renderFn();
  } finally {
    activeDispatcher = prev;
  }
}

export const Fragment = REACT_FRAGMENT_TYPE;

export function createElement(type, props, ...children) {
  const normalizedProps = { ...(props || {}) };
  const key = normalizedProps.key !== undefined ? String(normalizedProps.key) : null;
  const ref = normalizedProps.ref !== undefined ? normalizedProps.ref : null;
  delete normalizedProps.key;
  if (children.length === 1) {
    normalizedProps.children = children[0];
  } else if (children.length > 1) {
    normalizedProps.children = children;
  }
  return {
    $$typeof: REACT_ELEMENT_TYPE,
    type,
    key,
    ref,
    props: normalizedProps,
  };
}

export function isValidElement(value) {
  return Boolean(value && typeof value === "object" && value.$$typeof === REACT_ELEMENT_TYPE);
}

export function cloneElement(element, config, ...children) {
  const merged = { ...element.props, ...(config || {}) };
  if (children.length === 1) {
    merged.children = children[0];
  } else if (children.length > 1) {
    merged.children = children;
  }
  return {
    ...element,
    key: config && config.key !== undefined ? String(config.key) : element.key,
    props: merged,
  };
}

export function useState(initialState) {
  if (activeDispatcher) {
    return activeDispatcher.useState(initialState);
  }
  const value = typeof initialState === "function" ? initialState() : initialState;
  return [value, () => {}];
}

export function useReducer(reducer, initialArg, init) {
  if (activeDispatcher) {
    return activeDispatcher.useReducer(reducer, initialArg, init);
  }
  const value = init ? init(initialArg) : initialArg;
  return [value, () => {}];
}

export function useEffect(effect, deps) {
  if (activeDispatcher) {
    return activeDispatcher.useEffect(effect, deps);
  }
}

export function useLayoutEffect(effect, deps) {
  if (activeDispatcher) {
    return activeDispatcher.useEffect(effect, deps);
  }
}

export function useRef(initialValue) {
  if (activeDispatcher) {
    return activeDispatcher.useRef(initialValue);
  }
  return { current: initialValue };
}

export function useMemo(factory, deps) {
  if (activeDispatcher) {
    return activeDispatcher.useMemo(factory, deps);
  }
  return factory();
}

export function useCallback(callback, deps) {
  if (activeDispatcher) {
    return activeDispatcher.useMemo(() => callback, deps);
  }
  return callback;
}

export function useId() {
  if (activeDispatcher) {
    return activeDispatcher.useId();
  }
  return ":ww-static:";
}

export function useSyncExternalStore(subscribe, getSnapshot) {
  if (activeDispatcher) {
    return activeDispatcher.useSyncExternalStore(subscribe, getSnapshot);
  }
  return getSnapshot();
}

export function createContext(defaultValue) {
  const context = {
    $$typeof: REACT_CONTEXT_TYPE,
    _currentValue: defaultValue,
    defaultValue,
    Provider({ value, children }) {
      context._currentValue = value;
      return children ?? null;
    },
  };
  return context;
}

export function useContext(context) {
  return context._currentValue;
}

export function memo(component) {
  return component;
}

export function forwardRef(render) {
  return function ForwardRefWrapper(props) {
    return render(props, props?.ref ?? null);
  };
}

export class Component {
  constructor(props) {
    this.props = props;
    this.state = {};
    this.__setStateUpdater = null;
  }
  setState(partial, callback) {
    if (typeof this.__setStateUpdater === "function") {
      this.__setStateUpdater(partial, callback);
      return;
    }
    const nextPatch =
      typeof partial === "function" ? partial(this.state, this.props) : partial;
    if (nextPatch && typeof nextPatch === "object") {
      this.state = { ...(this.state || {}), ...nextPatch };
    }
    if (typeof callback === "function") {
      callback();
    }
  }
  render() {
    return null;
  }
}
Component.prototype.isReactComponent = {};

export const Children = {
  toArray(children) {
    const out = [];
    const push = (item) => {
      if (item === null || item === undefined || typeof item === "boolean") return;
      if (Array.isArray(item)) {
        for (const sub of item) push(sub);
      } else {
        out.push(item);
      }
    };
    push(children);
    return out;
  },
};

const ReactDefault = {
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
  __withHookDispatcher,
};

export default ReactDefault;
`;

const JSX_RUNTIME_SHIM_SOURCE = `
import { Fragment } from "react";

const REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");

export { Fragment };

export function jsx(type, props, key) {
  const normalizedProps = { ...(props || {}) };
  return {
    $$typeof: REACT_ELEMENT_TYPE,
    type,
    key: key !== undefined ? String(key) : null,
    ref: normalizedProps.ref !== undefined ? normalizedProps.ref : null,
    props: normalizedProps,
  };
}

export const jsxs = jsx;
export const jsxDEV = jsx;

export default { Fragment, jsx, jsxs, jsxDEV };
`;

const REACT_DOM_SHIM_SOURCE = `
export function flushSync(fn) {
  return fn();
}
export function createPortal(children) {
  return children;
}
export default { flushSync, createPortal };
`;

const REACT_DOM_CLIENT_SHIM_SOURCE = `
export function createRoot(container) {
  let latestElement = null;
  return {
    render(element) {
      latestElement = element;
      if (container && typeof container === "object") {
        container.__renderedElement = element;
      }
    },
    unmount() {
      latestElement = null;
      if (container && typeof container === "object") {
        container.__renderedElement = null;
      }
    },
    get current() {
      return latestElement;
    },
  };
}
export default { createRoot };
`;

const CORDIS_SHIM_SOURCE = `
export class Service {
  constructor(ctx, name) {
    this.ctx = ctx;
    this.name = name;
  }
}
export class Context {}
export default { Service, Context };
`;

const ZOD_SHIM_SOURCE = `
function makeSchema(kind) {
  return {
    _kind: kind,
    optional() { return this; },
    nullable() { return this; },
    default() { return this; },
    describe() { return this; },
    parse(v) { return v; },
  };
}
export const z = {
  string: () => makeSchema("string"),
  number: () => makeSchema("number"),
  boolean: () => makeSchema("boolean"),
  array: () => makeSchema("array"),
  object: () => makeSchema("object"),
  enum: () => makeSchema("enum"),
  record: () => makeSchema("record"),
  unknown: () => makeSchema("unknown"),
};
export default z;
`;

const SHIM_MAP = new Map([
  ["react", REACT_SHIM_SOURCE],
  ["react/jsx-runtime", JSX_RUNTIME_SHIM_SOURCE],
  ["react/jsx-dev-runtime", JSX_RUNTIME_SHIM_SOURCE],
  ["react-dom", REACT_DOM_SHIM_SOURCE],
  ["react-dom/client", REACT_DOM_CLIENT_SHIM_SOURCE],
  ["@deepseek-ai/cordis", CORDIS_SHIM_SOURCE],
  ["zod", ZOD_SHIM_SOURCE],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (SHIM_MAP.has(specifier)) {
      return {
        shortCircuit: true,
        url: `${VIRTUAL_PREFIX}${specifier}`,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(VIRTUAL_PREFIX)) {
      const specifier = url.slice(VIRTUAL_PREFIX.length);
      const source = SHIM_MAP.get(specifier);
      if (source !== undefined) {
        return {
          shortCircuit: true,
          format: "module",
          source,
        };
      }
    }
    return nextLoad(url, context);
  },
});
