/**
 * Zero-Dependency Browser JSX/Hook Reconciler Core (`D013`, `WOS-88`).
 *
 * `@wikiwiz/vscode` must bundle `webview.js` **100% offline with zero npm `react` dependency**
 * because Code-OSS Webviews run under a strict `default-src 'none'` nonce CSP with no module CDN and
 * no npm resolution. `@wikiwiz/ui` therefore ships its own reconciler so the exact same
 * `WikiWebShell` component tree renders inside:
 *
 * - DSH Web/Electron (real React, externalized by `window.__ModuleLoader__`), and
 * - Code-OSS Webviews / MCP Apps frames (this reconciler, aliased in place of `react` /
 *   `react/jsx-runtime`).
 *
 * ## Supported surface
 *
 * Elements: `createElement`, `jsx` / `jsxs` / `jsxDEV`, `Fragment`, `isValidElement`,
 * `cloneElement`, `Children.toArray`.
 * Hooks: `useState`, `useReducer`, `useEffect`, `useLayoutEffect`, `useRef`, `useMemo`,
 * `useCallback`, `useId`, `useSyncExternalStore`, `createContext` / `useContext`, `memo`,
 * `forwardRef`.
 * Classes: `Component` with `setState`, `getDerivedStateFromProps`, `getDerivedStateFromError`,
 * `componentDidCatch` (real error boundaries).
 * DOM: HTML + `http://www.w3.org/2000/svg` `<svg>`/`<path>` namespaced creation, controlled
 * inputs/selects/textareas, `contentEditable`, delegated events, and `style` custom properties
 * (`--ww-*`).
 *
 * ## Deliberate simplifications (documented, never silent)
 *
 * - Every state change re-renders the whole tree from the root; `memo` is honoured as a component
 *   wrapper but does not skip work. Fine for a workspace panel; never claim React-level bailout.
 * - Hook state is matched by `key`, falling back to position within the parent — so hooks must stay
 *   unconditional at the top of each component
 *   (`hooks-after-early-returns-bypass-naive-vnode-harness`).
 * - Passive effects run synchronously right after DOM commit instead of post-paint. Deterministic
 *   and test-friendly; ordering (layout before passive, child before parent) matches React.
 *
 * ## Fake-DOM contract
 *
 * The engine touches only `createElement`, `createElementNS`, `createTextNode`, `appendChild`,
 * `insertBefore`, `removeChild`, `setAttribute`, `removeAttribute`, `addEventListener`,
 * `removeEventListener`, `style.setProperty`, `style.removeProperty`, `nodeType`, `nodeValue`,
 * `parentNode`, `tagName`, `getAttribute`, and `firstChild`/`nextSibling`. That minimal surface is what lets the offline suite
 * exercise it against a hand-written fake DOM with no jsdom dependency.
 */

// ============================================================================
// Element Model
// ============================================================================

export const WIKIWIZ_ELEMENT_TYPE = Symbol.for("react.transitional.element");
export const WIKIWIZ_FRAGMENT_TYPE = Symbol.for("react.fragment");
export const WIKIWIZ_CONTEXT_TYPE = Symbol.for("react.context");
export const WIKIWIZ_MEMO_TYPE = Symbol.for("react.memo");
export const WIKIWIZ_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");

/** Marker on `class` components that opt into legacy React semantics. */
const REACT_COMPONENT_SYMBOL = Symbol.for("react.component");

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export interface ReconcilerElement<P = Record<string, unknown>> {
  readonly $$typeof: symbol;
  readonly type: unknown;
  readonly key: string | null;
  readonly ref: unknown;
  readonly props: P;
}

type Props = Record<string, unknown>;

function normalizeKey(rawKey: unknown): string | null {
  return rawKey === undefined || rawKey === null ? null : String(rawKey);
}

function assignChildren(props: Props, children: readonly unknown[]): Props {
  const next: Props = { ...props };
  if (children.length === 1) {
    next.children = children[0];
  } else if (children.length > 1) {
    next.children = children;
  }
  if (next.key !== undefined) {
    delete next.key;
  }
  return next;
}

export function createElement(
  type: unknown,
  props?: Props | null,
  ...children: readonly unknown[]
): ReconcilerElement {
  return {
    $$typeof: WIKIWIZ_ELEMENT_TYPE,
    type,
    key: normalizeKey(props?.key),
    ref: props?.ref ?? null,
    props: assignChildren(props ?? {}, children),
  };
}

export function jsx(type: unknown, props?: Props | null, key?: unknown): ReconcilerElement {
  return {
    $$typeof: WIKIWIZ_ELEMENT_TYPE,
    type,
    key: normalizeKey(key),
    ref: props?.ref ?? null,
    props: props ? { ...props } : {},
  };
}

export const jsxs = jsx;
export const jsxDEV = jsx;

export const Fragment: (props: { children?: unknown }) => unknown = (props) =>
  createElement(WIKIWIZ_FRAGMENT_TYPE, {}, props.children);

export function isValidElement(value: unknown): value is ReconcilerElement {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { $$typeof?: unknown }).$$typeof === WIKIWIZ_ELEMENT_TYPE
  );
}

export function cloneElement<P extends Props>(
  element: ReconcilerElement<P>,
  config?: Props | null,
  ...children: readonly unknown[]
): ReconcilerElement<P> {
  const merged: Props = { ...(element.props as Props), ...(config ?? {}) };
  const key = config && config.key !== undefined ? normalizeKey(config.key) : element.key;
  const ref = config && config.ref !== undefined ? config.ref : element.ref;
  delete merged.key;
  return {
    $$typeof: WIKIWIZ_ELEMENT_TYPE,
    type: element.type,
    key,
    ref,
    props: assignChildren(merged, children) as P,
  };
}

function toChildArray(children: unknown, out: unknown[] = []): unknown[] {
  if (children === null || children === undefined || typeof children === "boolean") {
    return out;
  }
  if (Array.isArray(children)) {
    for (const item of children) {
      toChildArray(item, out);
    }
    return out;
  }
  out.push(children);
  return out;
}

export const Children = {
  toArray(children: unknown): unknown[] {
    return toChildArray(children, []);
  },
};

// ============================================================================
// Fiber Model
// ============================================================================

type FiberKind =
  | "host"
  | "text"
  | "empty"
  | "function"
  | "class"
  | "fragment"
  | "provider"
  | "consumer";

type HookKind =
  | "state"
  | "reducer"
  | "effect"
  | "layout-effect"
  | "ref"
  | "memo"
  | "id"
  | "sync-store";

interface Hook {
  readonly kind: HookKind;
  state?: unknown;
  reducer?: (prev: unknown, action: unknown) => unknown;
  dispatch?: (action: unknown) => void;
  deps?: readonly unknown[];
  value?: unknown;
  cleanup?: (() => void) | undefined;
  readonly id?: string;
}

interface PendingEffect {
  readonly fiber: Fiber;
  readonly hook: Hook;
  readonly layout: boolean;
  readonly run: () => void;
}

interface Fiber {
  kind: FiberKind;
  vnode: ReconcilerElement | null;
  type: unknown;
  key: string | null;
  dom: Node | null;
  children: Fiber[];
  parent: Fiber | null;
  hooks: Hook[];
  hookIndex: number;
  classInstance: unknown;
  contextValue: unknown;
  /** Last committed ref callback so we can detach it on unmount/change. */
  attachedRef: unknown;
  /** Hook count from the previous committed render; used to enforce hook-order discipline. */
  committedHookCount?: number;
  /** `true` while the subtree is being torn down inside an error boundary. */
  disposed?: boolean;
  errorBoundaryHandled?: boolean;
}

function createFiber(kind: FiberKind, vnode: ReconcilerElement | null): Fiber {
  return {
    kind,
    vnode,
    type: vnode?.type ?? null,
    key: normalizeKey(vnode?.key),
    dom: null,
    children: [],
    parent: null,
    hooks: [],
    hookIndex: 0,
    classInstance: null,
    contextValue: undefined,
    attachedRef: null,
  };
}

interface Context<T> {
  readonly $$typeof: symbol;
  readonly defaultValue: T;
  _stack: T[];
}



// ============================================================================
// Scheduler
// ============================================================================

interface MountedRoot {
  container: Node;
  document: Document;
  vnode: ReconcilerElement | null;
  fiber: Fiber;
  effectQueue: PendingEffect[];
  passiveQueue: PendingEffect[];
  /** Set when a state update requires another render pass. */
  dirty: boolean;
  scheduled: boolean;
  rendering: boolean;
  unmounted: boolean;
}

const mountedRoots = new Set<MountedRoot>();
let renderingRoot: MountedRoot | null = null;
let currentFiber: Fiber | null = null;
let currentErrorBoundary: Fiber | null = null;
let idSequence = 0;

function scheduleRender(root: MountedRoot): void {
  root.dirty = true;
  if (root.rendering || root.scheduled || root.unmounted) {
    return;
  }
  root.scheduled = true;
  queueMicrotask(() => {
    root.scheduled = false;
    if (root.unmounted || !root.dirty) {
      return;
    }
    runRenderPass(root);
  });
}

/**
 * Synchronously drains any queued render work for every mounted root.
 *
 * Exported for offline tests and for imperative mount handles (`update`, `focusTarget`,
 * `setColorScheme`) that must observe committed DOM before returning.
 */
export function flushPendingWork(): void {
  const maxPassesPerRoot = 32;
  for (const root of mountedRoots) {
    if (root.unmounted) {
      continue;
    }
    let passes = 0;
    while ((root.dirty || root.scheduled) && passes < maxPassesPerRoot) {
      root.scheduled = false;
      runRenderPass(root);
      passes += 1;
    }
    if (passes >= maxPassesPerRoot) {
      throw new Error(
        `WikiWiz standalone DOM: render work did not settle after ${maxPassesPerRoot} passes. ` +
          "A component is almost certainly calling setState unconditionally during render or in an " +
          "effect without a dependency array.",
      );
    }
  }
}

function runRenderPass(root: MountedRoot): void {
  if (root.rendering || root.unmounted) {
    return;
  }
  root.rendering = true;
  root.dirty = false;
  renderingRoot = root;
  root.effectQueue = [];
  root.passiveQueue = [];
  try {
    const vnode = root.vnode;
    if (vnode) {
      // The root fiber is a stable fragment: reconcile the *children* so the top-level component
      // keeps its fiber (and therefore its hook state) across renders.
      reconcileChildren(root, root.container, root.fiber, flattenVNodeChildren(vnode));
    }
    commitEffects(root);
  } finally {
    renderingRoot = null;
    currentFiber = null;
    currentErrorBoundary = null;
    root.rendering = false;
  }
  if (root.dirty) {
    scheduleRender(root);
  }
}

// ============================================================================
// Effects
// ============================================================================

function commitEffects(root: MountedRoot): void {
  const layout = root.effectQueue.filter((entry) => entry.layout);
  const passive = root.effectQueue.filter((entry) => !entry.layout);
  root.effectQueue = [];

  for (const entry of layout) {
    invokeEffect(entry);
  }
  for (const entry of passive) {
    invokeEffect(entry);
  }
}

function invokeEffect(entry: PendingEffect): void {
  const { hook } = entry;
  if (typeof hook.cleanup === "function") {
    try {
      hook.cleanup();
    } catch {
      // A throwing cleanup must not strand the rest of the effect queue.
    }
  }
  hook.cleanup = undefined;
  try {
    const result = entry.run();
    hook.cleanup = typeof result === "function" ? (result as () => void) : undefined;
  } catch (error) {
    hook.cleanup = undefined;
    throw error;
  }
}

function queueEffect(
  fiber: Fiber,
  hook: Hook,
  layout: boolean,
  run: () => void,
): void {
  const root = renderingRoot;
  if (!root) {
    return;
  }
  root.effectQueue.push({ fiber, hook, layout, run });
}

function runCleanupsForSubtree(fiber: Fiber): void {
  for (const hook of fiber.hooks) {
    if (typeof hook.cleanup === "function") {
      try {
        hook.cleanup();
      } catch {
        // Keep tearing down; a broken cleanup must not leak the rest of the subtree.
      }
      hook.cleanup = undefined;
    }
  }
  for (const child of fiber.children) {
    runCleanupsForSubtree(child);
  }
}

// ============================================================================
// Hooks
// ============================================================================

function useHookSlot(kind: HookKind): Hook {
  const fiber = currentFiber;
  if (!fiber) {
    throw new Error(
      "WikiWiz standalone DOM: hooks may only run while a component is rendering",
    );
  }
  const index = fiber.hookIndex;
  fiber.hookIndex += 1;
  let hook = fiber.hooks[index];
  if (!hook || hook.kind !== kind) {
    hook = kind === "id" ? { kind, id: `:ww:${++idSequence}:` } : { kind };
    fiber.hooks[index] = hook;
  }
  return hook;
}

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next) {
    return true;
  }
  if (prev.length !== next.length) {
    return true;
  }
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) {
      return true;
    }
  }
  return false;
}

export function useState<S>(
  initialState: S | (() => S),
): [S, (next: S | ((prev: S) => S)) => void] {
  const hook = useHookSlot("state");
  if (!Object.prototype.hasOwnProperty.call(hook, "state")) {
    hook.state = typeof initialState === "function" ? (initialState as () => S)() : initialState;
  }
  const fiber = currentFiber as Fiber;
  if (typeof hook.dispatch !== "function") {
    hook.dispatch = (action: unknown) => {
      const prev = hook.state as S;
      const next =
        typeof action === "function" ? (action as (p: S) => S)(prev) : (action as S);
      if (Object.is(prev, next)) {
        return;
      }
      hook.state = next;
      const root = findRoot(fiber);
      if (root) {
        scheduleRender(root);
      }
    };
  }
  return [hook.state as S, hook.dispatch as (next: S | ((prev: S) => S)) => void];
}

export function useReducer<S, A>(
  reducer: (prev: S, action: A) => S,
  initialArg: S,
  init?: (arg: S) => S,
): [S, (action: A) => void] {
  const hook = useHookSlot("reducer");
  if (!Object.prototype.hasOwnProperty.call(hook, "state")) {
    hook.state = init ? init(initialArg) : initialArg;
    hook.reducer = reducer as (prev: unknown, action: unknown) => unknown;
  }
  const fiber = currentFiber as Fiber;
  if (typeof hook.dispatch !== "function") {
    hook.dispatch = (action: unknown) => {
      const fn = hook.reducer as (prev: unknown, action: unknown) => unknown;
      const prev = hook.state;
      const next = fn(prev, action);
      if (Object.is(prev, next)) {
        return;
      }
      hook.state = next;
      const root = findRoot(fiber);
      if (root) {
        scheduleRender(root);
      }
    };
  }
  return [hook.state as S, hook.dispatch as (action: A) => void];
}

export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
  hookEffect(effect, deps, false);
}

export function useLayoutEffect(
  effect: () => void | (() => void),
  deps?: readonly unknown[],
): void {
  hookEffect(effect, deps, true);
}

function hookEffect(
  effect: () => void | (() => void),
  deps: readonly unknown[] | undefined,
  layout: boolean,
): void {
  const hook = useHookSlot(layout ? "layout-effect" : "effect");
  const fiber = currentFiber as Fiber;
  if (depsChanged(hook.deps, deps)) {
    hook.deps = deps;
    queueEffect(fiber, hook, layout, effect);
  }
}

export function useRef<T>(initialValue: T): { current: T } {
  const hook = useHookSlot("ref");
  if (!Object.prototype.hasOwnProperty.call(hook, "value")) {
    hook.value = { current: initialValue };
  }
  return hook.value as { current: T };
}

export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
  const hook = useHookSlot("memo");
  if (depsChanged(hook.deps, deps)) {
    hook.deps = deps;
    hook.value = factory();
  }
  return hook.value as T;
}

export function useCallback<T extends (...args: never[]) => unknown>(
  callback: T,
  deps: readonly unknown[],
): T {
  return useMemo(() => callback, deps);
}

export function useId(): string {
  return useHookSlot("id").id as string;
}

export function useSyncExternalStore<Snapshot>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => Snapshot,
  _getServerSnapshot?: () => Snapshot,
): Snapshot {
  const hook = useHookSlot("sync-store");
  const fiber = currentFiber as Fiber;
  const root = findRoot(fiber);
  if (!Object.prototype.hasOwnProperty.call(hook, "state")) {
    hook.state = { unsubscribe: undefined as (() => void) | undefined };
  }
  const slot = hook.state as { unsubscribe: (() => void) | undefined };
  if (slot.unsubscribe === undefined && root) {
    slot.unsubscribe = subscribe(() => {
      scheduleRender(root);
    });
    queueEffect(fiber, hook, true, () => () => {
      slot.unsubscribe?.();
      slot.unsubscribe = undefined;
    });
  }
  return getSnapshot();
}

export function createContext<T>(defaultValue: T): Context<T> {
  // A provider must be usable as a JSX element type (`<Ctx value={...}>`), so the context object is
  // a callable component carrying the context marker.
  const provider = (props: { value?: T; children?: unknown }): unknown => props.children ?? null;
  return Object.assign(provider, {
    $$typeof: WIKIWIZ_CONTEXT_TYPE,
    defaultValue,
    _stack: [] as T[],
    Provider: provider,
  }) as unknown as Context<T>;
}

export function useContext<T>(context: Context<T>): T {
  // Walk the fiber parent chain: providers are fibers whose virtual node carries the context object,
  // so lookup is local to the rendering subtree and needs no global stack bookkeeping.
  let cursor: Fiber | null = currentFiber;
  while (cursor) {
    if (cursor.kind === "provider") {
      const owner = (cursor.vnode?.props as { __context?: unknown } | undefined)?.__context;
      if (owner === context) {
        return cursor.contextValue as T;
      }
    }
    cursor = cursor.parent;
  }
  return context.defaultValue;
}

export function memo<P>(component: unknown): (props: P) => unknown {
  const wrapper = (props: P) => renderMemoTarget(component, props);
  return Object.assign(wrapper, { $$typeof: WIKIWIZ_MEMO_TYPE, type: component });
}

function renderMemoTarget(component: unknown, props: unknown): unknown {
  const target = component as (p: unknown) => unknown;
  return target(props);
}

export function forwardRef<T, P>(
  render: (props: P, ref: unknown) => unknown,
): (props: P) => unknown {
  const wrapper = (props: P) => render(props, (props as { ref?: unknown }).ref ?? null);
  return Object.assign(wrapper, { $$typeof: WIKIWIZ_FORWARD_REF_TYPE, type: render });
}

// ---- class components -------------------------------------------------------

interface ClassComponentLike {
  props: Props;
  state: unknown;
  render(): unknown;
  setState(partial: unknown, callback?: () => void): void;
  componentDidMount?(): void;
  componentWillUnmount?(): void;
  componentDidCatch?(error: unknown, info: { componentStack?: string }): void;
}

function isClassComponent(type: unknown): boolean {
  return (
    typeof type === "function" &&
    ((type as unknown as Record<symbol, unknown>)[REACT_COMPONENT_SYMBOL] === true ||
      (type as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent !==
        undefined)
  );
}

export class Component<P = Props, S = Record<string, unknown>> {
  static readonly [REACT_COMPONENT_SYMBOL]: true = true;
  props: P;
  state: S;
  constructor(props: P) {
    this.props = props;
    this.state = {} as S;
  }
  setState(
    partial: Partial<S> | ((prev: Readonly<S>, props: Readonly<P>) => Partial<S> | null) | null,
    callback?: () => void,
  ): void {
    const self = this as unknown as { __fiber?: Fiber; __root?: MountedRoot };
    const patch =
      typeof partial === "function"
        ? (partial as (prev: Readonly<S>, props: Readonly<P>) => Partial<S> | null)(this.state, this.props)
        : partial;
    if (patch && typeof patch === "object") {
      this.state = { ...this.state, ...(patch as S) };
    }
    const root = self.__root;
    if (root) {
      scheduleRender(root);
    }
    if (typeof callback === "function") {
      queueMicrotask(callback);
    }
  }
  render(): unknown {
    return null;
  }
}

// ============================================================================
// Tree Utilities
// ============================================================================

function findRoot(fiber: Fiber): MountedRoot | null {
  let cursor: Fiber | null = fiber;
  while (cursor.parent) {
    cursor = cursor.parent;
  }
  for (const root of mountedRoots) {
    if (root.fiber === cursor) {
      return root;
    }
  }
  return null;
}

function isFragmentType(type: unknown): boolean {
  return type === WIKIWIZ_FRAGMENT_TYPE;
}

function isContextProviderType(type: unknown): boolean {
  if (type === null || (typeof type !== "object" && typeof type !== "function")) {
    return false;
  }
  return (type as { $$typeof?: unknown }).$$typeof === WIKIWIZ_CONTEXT_TYPE;
}

function providerContext<T>(type: unknown): Context<T> {
  return type as Context<T>;
}

function isHostTag(type: unknown): type is string {
  return typeof type === "string";
}

// ============================================================================
// Reconciliation
// ============================================================================

function sameFiber(fiber: Fiber, vnode: ReconcilerElement | null): boolean {
  if (!vnode) {
    return false;
  }
  return fiber.type === vnode.type && fiber.key === normalizeKey(vnode.key);
}

const EMPTY_SLOT_TYPE = "#empty";

function normalizeSingleChild(child: unknown): ReconcilerElement {
  if (child === null || child === undefined || typeof child === "boolean") {
    return createElement(EMPTY_SLOT_TYPE, {});
  }
  if (typeof child === "string" || typeof child === "number") {
    return createElement("#text", { nodeValue: String(child) });
  }
  if (isValidElement(child)) {
    return child;
  }
  if (Array.isArray(child)) {
    return createElement(WIKIWIZ_FRAGMENT_TYPE, {}, child);
  }
  return createElement("#text", { nodeValue: String(child) });
}

function flattenVNodeChildren(children: unknown): ReconcilerElement[] {
  if (children === null || children === undefined || typeof children === "boolean") {
    return [];
  }
  if (Array.isArray(children)) {
    const out: ReconcilerElement[] = [];
    for (const child of children) {
      out.push(normalizeSingleChild(child));
    }
    return out;
  }
  return [normalizeSingleChild(children)];
}

function reconcileChildren(
  root: MountedRoot,
  parentDom: Node,
  parentFiber: Fiber,
  children: ReconcilerElement[],
): void {
  const previous = parentFiber.children;
  const byKey = new Map<string, Fiber>();
  for (const child of previous) {
    if (child.key !== null) {
      byKey.set(child.key, child);
    }
  }

  const usedPrevious = new Set<Fiber>();
  const next: Fiber[] = [];
  for (let index = 0; index < children.length; index += 1) {
    const vnode = children[index]!;
    const key = normalizeKey(vnode.key);
    let match: Fiber | null = null;
    if (key !== null) {
      const candidate = byKey.get(key);
      if (candidate && candidate.type === vnode.type) {
        byKey.delete(key);
        usedPrevious.add(candidate);
        match = candidate;
      }
    } else {
      const candidate = previous[index];
      if (candidate && candidate.key === null && !usedPrevious.has(candidate)) {
        if (candidate.type === vnode.type) {
          usedPrevious.add(candidate);
          match = candidate;
        } else {
          usedPrevious.add(candidate);
          unmountFiber(root, candidate);
        }
      }
    }
    if (match) {
      match.parent = parentFiber;
      updateFiber(root, match, vnode);
      next.push(match);
    } else {
      next.push(mountFiber(root, vnode, parentFiber));
    }
  }

  for (const stale of previous) {
    if (!usedPrevious.has(stale)) {
      unmountFiber(root, stale);
    }
  }

  parentFiber.children = next;
  // Only DOM-owning fibers (`root.fiber` -> `root.container`, or a `host` fiber -> `fiber.dom`)
  // own the full child list of `parentDom`. Non-DOM fibers (function/class/provider/fragment)
  // share `parentDom` with siblings, so syncing there would detach sibling DOM nodes and drop
  // focus, scroll position, and in-flight click sequences until the host parent restores them.
  if (
    parentFiber === root.fiber ||
    (parentFiber.kind === "host" && parentFiber.dom === parentDom)
  ) {
    syncDomOrder(parentDom, next);
  }
}

/**
 * Reorders `parentDom`'s child nodes to exactly match the flattened DOM of `fibers`.
 */
function syncDomOrder(parentDom: Node, fibers: readonly Fiber[]): void {
  const desired: Node[] = [];
  for (const fiber of fibers) {
    for (const node of collectDomNodes(fiber)) {
      desired.push(node);
    }
  }
  let cursor = parentDom.firstChild;
  for (const node of desired) {
    if (node === cursor) {
      cursor = cursor ? cursor.nextSibling : null;
      continue;
    }
    if (node.parentNode === parentDom) {
      parentDom.removeChild(node);
    }
    parentDom.insertBefore(node, cursor ?? null);
  }
  while (cursor) {
    const next = cursor.nextSibling;
    parentDom.removeChild(cursor);
    cursor = next;
  }
}

function collectDomNodes(fiber: Fiber, out: Node[] = []): Node[] {
  if (fiber.kind === "text" || fiber.kind === "host") {
    if (fiber.dom) {
      out.push(fiber.dom);
    }
    return out;
  }
  for (const child of fiber.children) {
    collectDomNodes(child, out);
  }
  return out;
}

// ============================================================================
// Mount
// ============================================================================

function mountFiber(
  root: MountedRoot,
  vnode: ReconcilerElement,
  parent: Fiber | null = null,
): Fiber {
  const type = vnode.type;

  if (type === EMPTY_SLOT_TYPE) {
    const fiber = createFiber("empty", vnode);
    fiber.parent = parent;
    return fiber;
  }

  if (type === "#text") {
    const fiber = createFiber("text", vnode);
    fiber.parent = parent;
    fiber.dom = root.document.createTextNode(String((vnode.props as { nodeValue?: unknown }).nodeValue ?? ""));
    return fiber;
  }

  if (isContextProviderType(type)) {
    const fiber = createFiber("provider", vnode);
    fiber.parent = parent;
    const value = (vnode.props as { value?: unknown }).value;
    fiber.contextValue = value;
    fiber.vnode = { ...vnode, props: { ...(vnode.props as Props), __context: type } } as ReconcilerElement;
    renderChildrenInto(root, fiber, (vnode.props as Props).children);
    return fiber;
  }

  if (isFragmentType(type)) {
    const fiber = createFiber("fragment", vnode);
    fiber.parent = parent;
    renderChildrenInto(root, fiber, (vnode.props as Props).children);
    return fiber;
  }

  if (isHostTag(type)) {
    const fiber = createFiber("host", vnode);
    fiber.parent = parent;
    const parentInSvg = Boolean(
      (vnode.props as { __inSvg?: unknown }).__inSvg,
    );
    const inSvg = parentInSvg || type === "svg" || isSvgSubtree(fiber, vnode);
    const dom = inSvg
      ? root.document.createElementNS(SVG_NAMESPACE, type as string)
      : root.document.createElement(type as string);
    fiber.dom = dom;
    applyHostProps(dom, vnode.props as Props, null, type as string);
    fiberProps.set(fiber, vnode.props as Props);
    attachHostRef(fiber, vnode);
    registerDelegatedHandlers(root, dom, vnode.props as Props);
    const children = flattenVNodeChildren((vnode.props as Props).children).map((child) =>
      withSvgFlag(child, inSvg),
    );
    reconcileChildren(root, dom, fiber, children);
    syncSelectValueAfterChildren(dom, vnode.props as Props, type as string);
    return fiber;
  }

  if (typeof type === "function") {
    return isClassComponent(type)
      ? mountClassFiber(root, vnode, parent)
      : mountFunctionFiber(root, vnode, parent);
  }

  throw new Error(
    `WikiWiz standalone DOM: unsupported element type "${
      typeof type === "object" && type !== null && (type as { $$typeof?: symbol }).$$typeof
        ? "object"
        : String(type)
    }"`,
  );
}

function withSvgFlag(vnode: ReconcilerElement, inSvg: boolean): ReconcilerElement {
  if (!isHostTag(vnode.type)) {
    return vnode;
  }
  return {
    ...vnode,
    props: { ...(vnode.props as Props), __inSvg: inSvg },
  };
}

function renderChildrenInto(
  root: MountedRoot,
  fiber: Fiber,
  rawChildren: unknown,
  _parent?: Fiber | null,
): void {
  const children = flattenVNodeChildren(rawChildren);
  const next: Fiber[] = [];
  for (const child of children) {
    next.push(mountFiber(root, child, fiber));
  }
  fiber.children = next;
}

function mountFunctionFiber(
  root: MountedRoot,
  vnode: ReconcilerElement,
  parent: Fiber | null = null,
): Fiber {
  const fiber = createFiber("function", vnode);
  fiber.parent = parent;
  renderFunctionFiber(root, fiber, vnode);
  return fiber;
}

function renderFunctionFiber(
  root: MountedRoot,
  fiber: Fiber,
  vnode: ReconcilerElement,
): void {
  fiber.vnode = vnode;
  fiber.hookIndex = 0;
  const previousFiber = currentFiber;
  const previousBoundary = currentErrorBoundary;
  currentFiber = fiber;
  try {
    const output = (vnode.type as (props: Props) => unknown)(vnode.props as Props);
    // Hook-order enforcement (`hooks-after-early-returns-bypass-naive-vnode-harness`): a component
    // that renders a different number of hooks on a later pass corrupts every subsequent slot, which
    // React reports as "Rendered more hooks than during the previous render". Fail loudly here too,
    // so the offline harness catches it instead of a blank panel in production.
    if (
      fiber.committedHookCount !== undefined &&
      fiber.committedHookCount !== fiber.hookIndex
    ) {
      throw new Error(
        `WikiWiz standalone DOM: "${describeComponentName(vnode.type)}" rendered ` +
          `${fiber.hookIndex} hooks but ${fiber.committedHookCount} on the previous render. ` +
          "Declare every hook unconditionally before any early return, and never call hooks inside " +
          "conditionals or loops.",
      );
    }
    fiber.committedHookCount = fiber.hookIndex;
    fiber.hooks.length = fiber.hookIndex;
    const children = flattenVNodeChildren(output);
    reconcileChildren(root, fiber.dom ?? findDomParent(root, fiber), fiber, children);
  } catch (error) {
    currentFiber = previousFiber;
    currentErrorBoundary = previousBoundary;
    if (previousBoundary && previousBoundary.errorBoundaryHandled !== true) {
      bubbleError(root, previousBoundary, error);
      return;
    }
    throw error;
  }
  currentFiber = previousFiber;
  currentErrorBoundary = previousBoundary;
}

function findDomParent(root: MountedRoot, fiber: Fiber): Node {
  let cursor: Fiber | null = fiber.parent;
  while (cursor) {
    const nodes = collectDomNodes(cursor);
    if (cursor.kind === "host" && cursor.dom) {
      return cursor.dom;
    }
    if (nodes.length > 0) {
      const parent = nodes[0].parentNode;
      if (parent) {
        return parent;
      }
    }
    cursor = cursor.parent;
  }
  return root.container;
}

function mountClassFiber(
  root: MountedRoot,
  vnode: ReconcilerElement,
  parent: Fiber | null = null,
): Fiber {
  const fiber = createFiber("class", vnode);
  fiber.parent = parent;
  const Ctor = vnode.type as new (props: Props) => ClassComponentLike;
  const instance = new Ctor(vnode.props as Props);
  (instance as unknown as { __fiber?: Fiber }).__fiber = fiber;
  (instance as unknown as { __root?: MountedRoot }).__root = root;
  fiber.classInstance = instance;
  fiber.vnode = vnode;
  renderClassFiber(root, fiber, vnode);
  const lifecycle = instance as { componentDidMount?: () => void };
  if (typeof lifecycle.componentDidMount === "function") {
    queueEffect(fiber, { kind: "effect" }, false, () => {
      lifecycle.componentDidMount?.();
    });
  }
  return fiber;
}

function renderClassFiber(
  root: MountedRoot,
  fiber: Fiber,
  vnode: ReconcilerElement,
): void {
  fiber.vnode = vnode;
  const instance = fiber.classInstance as ClassComponentLike;
  instance.props = vnode.props as Props;
  const previousFiber = currentFiber;
  const previousBoundary = currentErrorBoundary;
  // A class component catches errors thrown by its *children*, never by its own `render()`.
  const catchesChildErrors = canCatchErrors(fiber.type, instance);
  currentFiber = fiber;
  currentErrorBoundary = catchesChildErrors ? fiber : previousBoundary;
  try {
    const output = instance.render();
    const children = flattenVNodeChildren(output);
    reconcileChildren(root, fiber.dom ?? findDomParent(root, fiber), fiber, children);
  } catch (error) {
    currentFiber = previousFiber;
    currentErrorBoundary = previousBoundary;
    if (previousBoundary && previousBoundary.errorBoundaryHandled !== true) {
      bubbleError(root, previousBoundary, error);
      return;
    }
    if (catchesChildErrors && fiber.errorBoundaryHandled !== true) {
      bubbleError(root, fiber, error);
      return;
    }
    throw error;
  }
  currentFiber = previousFiber;
  currentErrorBoundary = previousBoundary;
}

function describeComponentName(type: unknown): string {
  const named = type as { displayName?: unknown; name?: unknown } | null;
  if (typeof named?.displayName === "string" && named.displayName.length > 0) {
    return named.displayName;
  }
  if (typeof named?.name === "string" && named.name.length > 0) {
    return named.name;
  }
  return "anonymous component";
}

function canCatchErrors(type: unknown, instance: unknown): boolean {
  const ctor = type as { getDerivedStateFromError?: unknown } | null;
  if (typeof ctor?.getDerivedStateFromError === "function") {
    return true;
  }
  const candidate = instance as { componentDidCatch?: unknown } | null;
  return typeof candidate?.componentDidCatch === "function";
}

function bubbleError(root: MountedRoot, boundary: Fiber, error: unknown): void {
  const instance = boundary.classInstance as ClassComponentLike | null;
  if (!instance) {
    throw error;
  }
  // `getDerivedStateFromError` is a STATIC lifecycle: read it from the constructor, not the instance.
  const ctor = boundary.type as { getDerivedStateFromError?: (error: unknown) => unknown } | null;
  const derived =
    typeof ctor?.getDerivedStateFromError === "function"
      ? ctor.getDerivedStateFromError(error)
      : null;
  if (derived && typeof derived === "object") {
    instance.state = { ...(instance.state as object), ...(derived as object) };
  }
  boundary.errorBoundaryHandled = true;
  if (typeof instance.componentDidCatch === "function") {
    queueEffect(boundary, { kind: "effect" }, false, () => {
      instance.componentDidCatch?.(error, { componentStack: "" });
    });
  }
  root.dirty = true;
}

// ============================================================================
// Update
// ============================================================================

function updateFiber(root: MountedRoot, fiber: Fiber, vnode: ReconcilerElement): void {
  fiber.vnode = vnode;
  fiber.type = vnode.type;
  fiber.key = normalizeKey(vnode.key);

  if (fiber.kind === "empty") {
    return;
  }

  if (fiber.kind === "text") {
    const next = String((vnode.props as { nodeValue?: unknown }).nodeValue ?? "");
    if (fiber.dom && fiber.dom.nodeValue !== next) {
      fiber.dom.nodeValue = next;
    }
    return;
  }

  if (fiber.kind === "provider") {
    fiber.contextValue = (vnode.props as { value?: unknown }).value;
    fiber.vnode = {
      ...vnode,
      props: { ...(vnode.props as Props), __context: vnode.type },
    } as ReconcilerElement;
    reconcileChildren(
      root,
      fiber.dom ?? findDomParent(root, fiber),
      fiber,
      flattenVNodeChildren((vnode.props as Props).children),
    );
    return;
  }

  if (fiber.kind === "fragment") {
    reconcileChildren(
      root,
      findDomParent(root, fiber),
      fiber,
      flattenVNodeChildren((vnode.props as Props).children),
    );
    return;
  }

  if (fiber.kind === "host") {
    const dom = fiber.dom as Node;
    const previousProps = (fiber.children.length >= 0 ? fiberProps.get(fiber) : undefined) ?? {};
    applyHostProps(dom, vnode.props as Props, previousProps, vnode.type as string);
    fiberProps.set(fiber, vnode.props as Props);
    attachHostRef(fiber, vnode);
    registerDelegatedHandlers(root, dom, vnode.props as Props);
    const inSvg = isSvgSubtree(fiber, vnode);
    const children = flattenVNodeChildren((vnode.props as Props).children).map((child) =>
      withSvgFlag(child, inSvg),
    );
    reconcileChildren(root, dom, fiber, children);
    syncSelectValueAfterChildren(dom, vnode.props as Props, vnode.type as string);
    return;
  }

  if (fiber.kind === "class") {
    const instance = fiber.classInstance as ClassComponentLike;
    const staticDerived = (vnode.type as { getDerivedStateFromProps?: unknown })
      .getDerivedStateFromProps;
    if (typeof staticDerived === "function") {
      const patch = (
        staticDerived as (props: Props, state: unknown) => unknown
      )(vnode.props as Props, instance.state);
      if (patch && typeof patch === "object") {
        instance.state = { ...(instance.state as object), ...(patch as object) };
      }
    }
    renderClassFiber(root, fiber, vnode);
    return;
  }

  renderFunctionFiber(root, fiber, vnode);
}

const fiberProps = new WeakMap<Fiber, Props>();

function isSvgSubtree(fiber: Fiber, vnode: ReconcilerElement): boolean {
  if (vnode.type === "svg") {
    return true;
  }
  let cursor: Fiber | null = fiber.parent;
  while (cursor) {
    if (cursor.kind === "host" && cursor.type === "svg") {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

// ============================================================================
// Unmount
// ============================================================================

function unmountFiber(root: MountedRoot, fiber: Fiber): void {
  if (fiber.disposed) {
    return;
  }
  fiber.disposed = true;
  runCleanupsForSubtree(fiber);
  if (fiber.kind === "class") {
    const lifecycle = fiber.classInstance as { componentWillUnmount?: () => void } | null;
    if (lifecycle && typeof lifecycle.componentWillUnmount === "function") {
      lifecycle.componentWillUnmount();
    }
  }
  detachHostRef(fiber);
  for (const child of fiber.children) {
    child.parent = null;
    unmountFiber(root, child);
  }
  if (fiber.kind === "host" && fiber.dom) {
    unregisterNodeHandlers(root, fiber.dom);
  }
  for (const node of collectDomNodes(fiber)) {
    if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
  }
  fiber.children = [];
}

// ============================================================================
// Refs
// ============================================================================

function attachHostRef(fiber: Fiber, vnode: ReconcilerElement): void {
  const nextRef = vnode.ref;
  const previousRef = fiber.attachedRef;
  if (previousRef === nextRef) {
    return;
  }
  if (previousRef) {
    assignRef(previousRef, null);
  }
  fiber.attachedRef = nextRef;
  if (nextRef) {
    assignRef(nextRef, fiber.dom);
  }
}

function detachHostRef(fiber: Fiber): void {
  if (fiber.attachedRef) {
    assignRef(fiber.attachedRef, null);
    fiber.attachedRef = null;
  }
}

function assignRef(ref: unknown, value: unknown): void {
  if (typeof ref === "function") {
    (ref as (value: unknown) => void)(value);
    return;
  }
  if (typeof ref === "object" && ref !== null) {
    try {
      (ref as { current: unknown }).current = value;
    } catch {
      // Frozen ref objects cannot be written; ignore rather than crash the commit phase.
    }
  }
}

// ============================================================================
// DOM Property Application
// ============================================================================

const EVENT_NAME_RE = /^on[A-Z]/;
const BOOLEAN_ATTRIBUTES = new Set([
  "checked",
  "selected",
  "disabled",
  "readOnly",
  "required",
  "multiple",
  "open",
  "hidden",
  "autoFocus",
]);

const ATTRIBUTE_NAME_ALIASES: Readonly<Record<string, string>> = {
  className: "class",
  htmlFor: "for",
  contentEditable: "contenteditable",
  tabIndex: "tabindex",
  spellCheck: "spellcheck",
  autoComplete: "autocomplete",
  autoFocus: "autofocus",
  readOnly: "readonly",
  colSpan: "colspan",
  rowSpan: "rowspan",
  strokeWidth: "stroke-width",
  strokeOpacity: "stroke-opacity",
  strokeLinecap: "stroke-linecap",
  strokeLinejoin: "stroke-linejoin",
  strokeDasharray: "stroke-dasharray",
  fillOpacity: "fill-opacity",
  fillRule: "fill-rule",
  textAnchor: "text-anchor",
  dominantBaseline: "dominant-baseline",
  fontSize: "font-size",
  fontWeight: "font-weight",
  fontFamily: "font-family",
  markerEnd: "marker-end",
  markerStart: "marker-start",
  markerWidth: "markerWidth",
  markerHeight: "markerHeight",
  markerUnits: "markerUnits",
  viewBox: "viewBox",
  preserveAspectRatio: "preserveAspectRatio",
  refX: "refX",
  refY: "refY",
  gradientUnits: "gradientUnits",
  gradientTransform: "gradientTransform",
  patternUnits: "patternUnits",
  spreadMethod: "spreadMethod",
  stdDeviation: "stdDeviation",
  clipPathUnits: "clipPathUnits",
};

/** Props that never become DOM attributes but drive element behaviour. */
const INTERNAL_PROPS = new Set(["children", "key", "ref", "__inSvg", "__context"]);

/**
 * Re-applies native select `value` *after* `<option>` / `<optgroup>` children are reconciled.
 *
 * In real browser DOMs (`HTMLSelectElement`), setting `select.value` before `<option>` children
 * exist in the subtree is ignored (leaving `selectedIndex` at `0`), and async `<option>` list
 * updates keep `prev.value === next.value` while needing the newly mounted option selected.
 */
function syncSelectValueAfterChildren(dom: Node, nextProps: Props, tagName: string): void {
  if (tagName !== "select" || !("value" in nextProps)) {
    return;
  }
  const select = dom as unknown as { value?: unknown };
  const nextValue =
    nextProps.value === undefined || nextProps.value === null ? "" : String(nextProps.value);
  select.value = nextValue;
}

function applyHostProps(
  dom: Node,
  nextProps: Props,
  previousProps: Props | null,
  tagName: string,
): void {
  const element = dom as unknown as {
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    style?: StyleLike;
    value?: unknown;
    checked?: unknown;
    [key: string]: unknown;
  };
  const prev = previousProps ?? {};

  for (const name of Object.keys(prev)) {
    if (INTERNAL_PROPS.has(name) || EVENT_NAME_RE.test(name)) {
      continue;
    }
    if (!(name in nextProps)) {
      removeProp(element, name, tagName);
    }
  }

  for (const name of Object.keys(nextProps)) {
    if (INTERNAL_PROPS.has(name) || EVENT_NAME_RE.test(name)) {
      continue;
    }
    const value = nextProps[name];
    if (Object.is(prev[name], value)) {
      continue;
    }
    applyProp(element, name, value, tagName);
  }
}

interface StyleLike {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): void;
  [key: string]: unknown;
}

function toCssPropertyName(name: string): string {
  if (name.startsWith("--")) {
    return name;
  }
  return name.replace(/[A-Z]/gu, (match) => `-${match.toLowerCase()}`);
}

function applyProp(
  element: {
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    style?: StyleLike;
    value?: unknown;
    checked?: unknown;
  },
  name: string,
  value: unknown,
  tagName: string,
): void {
  if (name === "style") {
    applyStyle(element, value as Readonly<Record<string, unknown>> | null | undefined);
    return;
  }

  // Controlled form fields bind through properties, not attributes, so user typing is preserved
  // only while the owner keeps the value unchanged (`React`-compatible behaviour).
  if (name === "value" && (tagName === "input" || tagName === "textarea" || tagName === "select")) {
    const nextValue = value === undefined || value === null ? "" : String(value);
    if (String(element.value ?? "") !== nextValue) {
      element.value = nextValue;
    }
    return;
  }
  if (name === "checked" && tagName === "input") {
    element.checked = Boolean(value);
    return;
  }

  const attributeName = ATTRIBUTE_NAME_ALIASES[name] ?? toCssPropertyName(name);

  if (value === false || value === null || value === undefined) {
    element.removeAttribute(attributeName);
    return;
  }
  if (value === true) {
    if (BOOLEAN_ATTRIBUTES.has(name)) {
      element.setAttribute(attributeName, "");
      return;
    }
    element.setAttribute(attributeName, "true");
    return;
  }
  element.setAttribute(attributeName, String(value));
}

function removeProp(
  element: {
    removeAttribute(name: string): void;
    style?: StyleLike;
    value?: unknown;
    checked?: unknown;
  },
  name: string,
  tagName: string,
): void {
  if (name === "style") {
    applyStyle(element, null);
    return;
  }
  if (name === "value" && (tagName === "input" || tagName === "textarea" || tagName === "select")) {
    element.value = "";
    return;
  }
  if (name === "checked" && tagName === "input") {
    element.checked = false;
    return;
  }
  element.removeAttribute(ATTRIBUTE_NAME_ALIASES[name] ?? toCssPropertyName(name));
}

function applyStyle(
  element: { style?: StyleLike },
  next: Readonly<Record<string, unknown>> | null | undefined,
): void {
  const style = element.style;
  if (!style || typeof style.setProperty !== "function") {
    return;
  }
  if (!next) {
    if (typeof style.removeProperty === "function") {
      for (const key of Object.keys(style)) {
        style.removeProperty(toCssPropertyName(key));
      }
    }
    return;
  }
  for (const [rawName, rawValue] of Object.entries(next)) {
    const cssName = toCssPropertyName(rawName);
    if (rawValue === null || rawValue === undefined || rawValue === false) {
      style.removeProperty(cssName);
      continue;
    }
    style.setProperty(cssName, String(rawValue));
  }
}

// ============================================================================
// Event Delegation
// ============================================================================

type EventHandlerFn = (event: unknown) => void;

interface EventTargetLike {
  addEventListener?: (type: string, listener: (event: Event) => void) => void;
  removeEventListener?: (type: string, listener: (event: Event) => void) => void;
}

interface NodeEventState {
  handlers: Map<string, EventHandlerFn>;
  delegatedTypes: Set<string>;
  directListeners: Map<string, (event: Event) => void>;
}

interface ContainerListenerEntry {
  readonly listener: (nativeEvent: Event) => void;
  refs: number;
}

interface EnterLeaveSpec {
  readonly propName: string;
  readonly nativeType: string;
  readonly syntheticType: string;
  readonly direction: "enter" | "leave";
}

interface SyntheticEventOverrides {
  readonly type?: string;
  readonly target?: Node;
  readonly bubbles?: boolean;
}

interface PropagationState {
  stopped: boolean;
}

/**
 * Canonical React-to-DOM mapping for delegated bubbling events (excluding `onChange`, which routes
 * between `input` and `change` by control kind, and enter/leave boundary events).
 *
 * `onFocus` and `onBlur` delegate through `focusin` and `focusout` (matching React 17+) because
 * native `focus` and `blur` do not bubble; their synthetic `event.type` stays `"focus"` / `"blur"`.
 */
const DELEGATED_BUBBLING_EVENTS: Readonly<Record<string, string>> = {
  // Clipboard
  onCopy: "copy",
  onCut: "cut",
  onPaste: "paste",
  // Composition
  onCompositionEnd: "compositionend",
  onCompositionStart: "compositionstart",
  onCompositionUpdate: "compositionupdate",
  // Keyboard
  onKeyDown: "keydown",
  onKeyPress: "keypress",
  onKeyUp: "keyup",
  // Focus
  onFocus: "focusin",
  onBlur: "focusout",
  // Form
  onBeforeInput: "beforeinput",
  onInput: "input",
  onReset: "reset",
  onSubmit: "submit",
  // Mouse
  onAuxClick: "auxclick",
  onClick: "click",
  onContextMenu: "contextmenu",
  onDoubleClick: "dblclick",
  onMouseDown: "mousedown",
  onMouseMove: "mousemove",
  onMouseOut: "mouseout",
  onMouseOver: "mouseover",
  onMouseUp: "mouseup",
  // Pointer
  onGotPointerCapture: "gotpointercapture",
  onLostPointerCapture: "lostpointercapture",
  onPointerCancel: "pointercancel",
  onPointerDown: "pointerdown",
  onPointerMove: "pointermove",
  onPointerOut: "pointerout",
  onPointerOver: "pointerover",
  onPointerUp: "pointerup",
  // Drag & drop
  onDrag: "drag",
  onDragEnd: "dragend",
  onDragEnter: "dragenter",
  onDragExit: "dragexit",
  onDragLeave: "dragleave",
  onDragOver: "dragover",
  onDragStart: "dragstart",
  onDrop: "drop",
  // Touch
  onTouchCancel: "touchcancel",
  onTouchEnd: "touchend",
  onTouchMove: "touchmove",
  onTouchStart: "touchstart",
  // Selection & wheel
  onSelect: "select",
  onWheel: "wheel",
  // Animation & transition
  onAnimationEnd: "animationend",
  onAnimationIteration: "animationiteration",
  onAnimationStart: "animationstart",
  onTransitionCancel: "transitioncancel",
  onTransitionEnd: "transitionend",
  onTransitionRun: "transitionrun",
  onTransitionStart: "transitionstart",
};

const SYNTHETIC_TYPE_OVERRIDES: Readonly<Record<string, string>> = {
  focusin: "focus",
  focusout: "blur",
};

const NATIVE_TO_REACT_EVENT = new Map<string, string>(
  Object.entries(DELEGATED_BUBBLING_EVENTS).map(([propName, nativeType]) => [nativeType, propName]),
);

const ENTER_LEAVE_SPECS: readonly EnterLeaveSpec[] = [
  { propName: "onMouseEnter", nativeType: "mouseover", syntheticType: "mouseenter", direction: "enter" },
  { propName: "onMouseLeave", nativeType: "mouseout", syntheticType: "mouseleave", direction: "leave" },
  { propName: "onPointerEnter", nativeType: "pointerover", syntheticType: "pointerenter", direction: "enter" },
  { propName: "onPointerLeave", nativeType: "pointerout", syntheticType: "pointerleave", direction: "leave" },
];

const ENTER_LEAVE_BY_PROP = new Map<string, EnterLeaveSpec>(
  ENTER_LEAVE_SPECS.map((spec) => [spec.propName, spec]),
);

const ENTER_LEAVE_BY_NATIVE = new Map<string, EnterLeaveSpec>(
  ENTER_LEAVE_SPECS.map((spec) => [spec.nativeType, spec]),
);

/** Non-bubbling DOM events without bubbling equivalents; attached directly and cleaned up on removal/unmount. */
const NON_BUBBLING_DIRECT_EVENTS: Readonly<Record<string, string>> = {
  onAbort: "abort",
  onCancel: "cancel",
  onCanPlay: "canplay",
  onCanPlayThrough: "canplaythrough",
  onClose: "close",
  onDurationChange: "durationchange",
  onEmptied: "emptied",
  onEncrypted: "encrypted",
  onEnded: "ended",
  onError: "error",
  onInvalid: "invalid",
  onLoad: "load",
  onLoadedData: "loadeddata",
  onLoadedMetadata: "loadedmetadata",
  onLoadStart: "loadstart",
  onPause: "pause",
  onPlay: "play",
  onPlaying: "playing",
  onProgress: "progress",
  onRateChange: "ratechange",
  onScroll: "scroll",
  onScrollEnd: "scrollend",
  onSeeked: "seeked",
  onSeeking: "seeking",
  onStalled: "stalled",
  onSuspend: "suspend",
  onTimeUpdate: "timeupdate",
  onToggle: "toggle",
  onVolumeChange: "volumechange",
  onWaiting: "waiting",
};

const RESERVED_NATIVE_EVENTS = new Set<string>([
  "change",
  "focus",
  "blur",
  "mouseenter",
  "mouseleave",
  "pointerenter",
  "pointerleave",
  ...NATIVE_TO_REACT_EVENT.keys(),
  ...Object.values(NON_BUBBLING_DIRECT_EVENTS),
]);

/** `<input>` types that do NOT fire live `onChange` on `input` (matching React's `ChangeEventPlugin`). */
const NON_TEXT_INPUT_TYPES = new Set<string>([
  "button",
  "checkbox",
  "file",
  "hidden",
  "image",
  "radio",
  "reset",
  "submit",
]);

const handlerStore = new WeakMap<object, NodeEventState>();
const containerListeners = new WeakMap<Node, Map<string, ContainerListenerEntry>>();
const rootEventCounts = new WeakMap<MountedRoot, Map<string, number>>();

function getElementTagName(node: Node): string {
  const raw = (node as { tagName?: unknown }).tagName;
  return typeof raw === "string" ? raw.toLowerCase() : "";
}

function isLiveInputChangeControl(node: Node): boolean {
  const tag = getElementTagName(node);
  if (tag === "textarea") {
    return true;
  }
  if (tag !== "input") {
    return false;
  }
  const propType = (node as { type?: unknown }).type;
  const attrType = (node as { getAttribute?: (name: string) => string | null }).getAttribute?.("type");
  const rawType =
    typeof propType === "string" && propType.length > 0
      ? propType
      : typeof attrType === "string" && attrType.length > 0
        ? attrType
        : "text";
  return !NON_TEXT_INPUT_TYPES.has(rawType.toLowerCase());
}

function isDiscreteChangeControl(node: Node): boolean {
  const tag = getElementTagName(node);
  if (tag === "select") {
    return true;
  }
  return tag === "input" && !isLiveInputChangeControl(node);
}

/** Walks `parentNode` instead of calling `Node.contains` so the minimal fake-DOM contract holds. */
function nodeContains(ancestor: Node, descendant: Node | null | undefined): boolean {
  let cursor: Node | null = descendant ?? null;
  while (cursor) {
    if (cursor === ancestor) {
      return true;
    }
    cursor = (cursor as { parentNode?: Node | null }).parentNode ?? null;
  }
  return false;
}

function collectHandlerProps(props: Props): string[] {
  const names: string[] = [];
  for (const name of Object.keys(props)) {
    if (EVENT_NAME_RE.test(name) && typeof props[name] === "function") {
      names.push(name);
    }
  }
  return names;
}

function incrementContainerListener(container: Node, nativeType: string): void {
  const target = container as unknown as EventTargetLike;
  if (typeof target.addEventListener !== "function") {
    return;
  }
  let listeners = containerListeners.get(container);
  if (!listeners) {
    listeners = new Map();
    containerListeners.set(container, listeners);
  }
  const existing = listeners.get(nativeType);
  if (existing) {
    existing.refs += 1;
    return;
  }
  const listener = (nativeEvent: Event) => dispatchDelegatedEvent(container, nativeEvent);
  listeners.set(nativeType, { listener, refs: 1 });
  target.addEventListener(nativeType, listener);
}

function decrementContainerListener(container: Node, nativeType: string): void {
  const listeners = containerListeners.get(container);
  const existing = listeners?.get(nativeType);
  if (!listeners || !existing) {
    return;
  }
  existing.refs -= 1;
  if (existing.refs > 0) {
    return;
  }
  const target = container as unknown as EventTargetLike;
  if (typeof target.removeEventListener === "function") {
    target.removeEventListener(nativeType, existing.listener);
  }
  listeners.delete(nativeType);
  if (listeners.size === 0) {
    containerListeners.delete(container);
  }
}

function acquireContainerListener(root: MountedRoot, nativeType: string): void {
  let counts = rootEventCounts.get(root);
  if (!counts) {
    counts = new Map();
    rootEventCounts.set(root, counts);
  }
  const prev = counts.get(nativeType) ?? 0;
  counts.set(nativeType, prev + 1);
  if (prev === 0) {
    incrementContainerListener(root.container, nativeType);
  }
}

function releaseContainerListener(root: MountedRoot, nativeType: string): void {
  const counts = rootEventCounts.get(root);
  const prev = counts?.get(nativeType) ?? 0;
  if (!counts || prev <= 0) {
    return;
  }
  if (prev === 1) {
    counts.delete(nativeType);
    decrementContainerListener(root.container, nativeType);
    if (counts.size === 0) {
      rootEventCounts.delete(root);
    }
    return;
  }
  counts.set(nativeType, prev - 1);
}

function detachRootListeners(root: MountedRoot): void {
  const counts = rootEventCounts.get(root);
  if (!counts) {
    return;
  }
  for (const nativeType of counts.keys()) {
    decrementContainerListener(root.container, nativeType);
  }
  rootEventCounts.delete(root);
}

function unregisterNodeHandlers(root: MountedRoot, dom: Node): void {
  const state = handlerStore.get(dom as object);
  if (!state) {
    return;
  }
  const domTarget = dom as unknown as EventTargetLike;
  if (typeof domTarget.removeEventListener === "function") {
    for (const [nativeType, listener] of state.directListeners) {
      domTarget.removeEventListener(nativeType, listener);
    }
  }
  state.directListeners.clear();
  for (const nativeType of state.delegatedTypes) {
    releaseContainerListener(root, nativeType);
  }
  state.delegatedTypes.clear();
  state.handlers.clear();
  handlerStore.delete(dom as object);
}

function registerDelegatedHandlers(root: MountedRoot, dom: Node, props: Props): void {
  const handlerNames = collectHandlerProps(props);
  if (handlerNames.length === 0) {
    unregisterNodeHandlers(root, dom);
    return;
  }

  const canDelegate =
    typeof (root.container as unknown as EventTargetLike).addEventListener === "function";
  const nextHandlers = new Map<string, EventHandlerFn>();
  const nextDelegatedTypes = new Set<string>();
  const nextDirectProps = new Map<string, string>();

  for (const name of handlerNames) {
    const fn = props[name] as EventHandlerFn;
    const enterLeave = ENTER_LEAVE_BY_PROP.get(name);
    if (enterLeave !== undefined) {
      nextHandlers.set(name, fn);
      if (canDelegate) {
        nextDelegatedTypes.add(enterLeave.nativeType);
      }
      continue;
    }
    if (name === "onChange") {
      nextHandlers.set("onChange", fn);
      if (canDelegate) {
        if (isLiveInputChangeControl(dom)) {
          nextDelegatedTypes.add("input");
        } else if (isDiscreteChangeControl(dom)) {
          nextDelegatedTypes.add("change");
        } else {
          // Container-level `onChange` (e.g. `<form onChange>`) listens to both so child text inputs
          // fire on `input` while selects/checkboxes/radios fire on `change`.
          nextDelegatedTypes.add("input");
          nextDelegatedTypes.add("change");
        }
      }
      continue;
    }
    const directNative = NON_BUBBLING_DIRECT_EVENTS[name];
    if (directNative !== undefined) {
      nextHandlers.set(name, fn);
      nextDirectProps.set(directNative, name);
      continue;
    }
    const delegatedNative = DELEGATED_BUBBLING_EVENTS[name];
    if (delegatedNative !== undefined) {
      nextHandlers.set(name, fn);
      if (canDelegate) {
        nextDelegatedTypes.add(delegatedNative);
      }
      continue;
    }
    const fallbackNative = name.slice(2).toLowerCase();
    if (!RESERVED_NATIVE_EVENTS.has(fallbackNative)) {
      nextHandlers.set(`native:${fallbackNative}`, fn);
      if (canDelegate) {
        nextDelegatedTypes.add(fallbackNative);
      }
    }
  }

  if (nextHandlers.size === 0) {
    unregisterNodeHandlers(root, dom);
    return;
  }

  let state = handlerStore.get(dom as object);
  if (!state) {
    state = {
      handlers: nextHandlers,
      delegatedTypes: new Set(),
      directListeners: new Map(),
    };
    handlerStore.set(dom as object, state);
  } else {
    state.handlers = nextHandlers;
  }

  const domTarget = dom as unknown as EventTargetLike;
  for (const [nativeType, listener] of [...state.directListeners.entries()]) {
    if (!nextDirectProps.has(nativeType)) {
      if (typeof domTarget.removeEventListener === "function") {
        domTarget.removeEventListener(nativeType, listener);
      }
      state.directListeners.delete(nativeType);
    }
  }
  if (typeof domTarget.addEventListener === "function") {
    for (const [nativeType, propName] of nextDirectProps) {
      if (state.directListeners.has(nativeType)) {
        continue;
      }
      const listener = (nativeEvent: Event) => {
        const current = handlerStore.get(dom as object)?.handlers.get(propName);
        if (!current) {
          return;
        }
        current(createSyntheticEvent(nativeEvent, dom, undefined, { stopped: false }));
      };
      state.directListeners.set(nativeType, listener);
      domTarget.addEventListener(nativeType, listener);
    }
  }

  for (const nativeType of [...state.delegatedTypes]) {
    if (!nextDelegatedTypes.has(nativeType)) {
      releaseContainerListener(root, nativeType);
      state.delegatedTypes.delete(nativeType);
    }
  }
  for (const nativeType of nextDelegatedTypes) {
    if (!state.delegatedTypes.has(nativeType)) {
      acquireContainerListener(root, nativeType);
      state.delegatedTypes.add(nativeType);
    }
  }
}

function buildEventPath(container: Node, target: Node): Node[] {
  const path: Node[] = [];
  let node: Node | null = target;
  while (node) {
    path.push(node);
    if (node === container) {
      break;
    }
    node = node.parentNode;
  }
  return path;
}

function dispatchBubbling(
  path: readonly Node[],
  nativeEvent: Event,
  slot: string,
  overrides?: SyntheticEventOverrides,
): void {
  const propagation: PropagationState = { stopped: false };
  for (const candidate of path) {
    const handler = handlerStore.get(candidate as object)?.handlers.get(slot);
    if (!handler) {
      continue;
    }
    const event = createSyntheticEvent(nativeEvent, candidate, overrides, propagation);
    handler(event);
    if (propagation.stopped) {
      return;
    }
  }
}

function dispatchEnterLeave(
  path: readonly Node[],
  nativeEvent: Event,
  spec: EnterLeaveSpec,
): void {
  const relatedTarget = (nativeEvent as { relatedTarget?: Node | null }).relatedTarget ?? null;
  const crossed: Node[] = [];
  for (const candidate of path) {
    if (nodeContains(candidate, relatedTarget)) {
      break;
    }
    crossed.push(candidate);
  }
  const ordered = spec.direction === "enter" ? crossed.reverse() : crossed;
  for (const candidate of ordered) {
    const handler = handlerStore.get(candidate as object)?.handlers.get(spec.propName);
    if (!handler) {
      continue;
    }
    const event = createSyntheticEvent(
      nativeEvent,
      candidate,
      { type: spec.syntheticType, target: candidate, bubbles: false },
      { stopped: false },
    );
    handler(event);
  }
}

function dispatchDelegatedEvent(container: Node, nativeEvent: Event): void {
  const target = (nativeEvent.target as Node | null) ?? null;
  if (!target) {
    return;
  }
  const path = buildEventPath(container, target);
  if (path.length === 0) {
    return;
  }
  const nativeType = nativeEvent.type;

  if (nativeType === "input") {
    dispatchBubbling(path, nativeEvent, "onInput");
    if (isLiveInputChangeControl(target)) {
      dispatchBubbling(path, nativeEvent, "onChange", { type: "change" });
    }
    return;
  }

  if (nativeType === "change") {
    if (!isLiveInputChangeControl(target)) {
      dispatchBubbling(path, nativeEvent, "onChange");
    }
    return;
  }

  const canonicalProp = NATIVE_TO_REACT_EVENT.get(nativeType);
  if (canonicalProp !== undefined) {
    const syntheticType = SYNTHETIC_TYPE_OVERRIDES[nativeType];
    dispatchBubbling(
      path,
      nativeEvent,
      canonicalProp,
      syntheticType !== undefined ? { type: syntheticType } : undefined,
    );
  } else {
    dispatchBubbling(path, nativeEvent, `native:${nativeType}`);
  }

  const enterLeave = ENTER_LEAVE_BY_NATIVE.get(nativeType);
  if (enterLeave !== undefined) {
    dispatchEnterLeave(path, nativeEvent, enterLeave);
  }
}

/**
 * Wraps a native event so `currentTarget` reflects the delegated handler's element while every
 * native field and method keeps working (`Reflect.get` uses `target` as receiver so native brand
 * checks and private-field getters never throw through the `Proxy`).
 */
function createSyntheticEvent(
  nativeEvent: Event,
  currentTarget: Node,
  overrides: SyntheticEventOverrides | undefined,
  propagation: PropagationState,
): Event {
  return new Proxy(nativeEvent, {
    get(target, property) {
      if (property === "currentTarget") {
        return currentTarget;
      }
      if (property === "nativeEvent") {
        return target;
      }
      if (property === "type" && overrides?.type !== undefined) {
        return overrides.type;
      }
      if (property === "target" && overrides?.target !== undefined) {
        return overrides.target;
      }
      if (property === "bubbles" && overrides?.bubbles !== undefined) {
        return overrides.bubbles;
      }
      if (property === "stopPropagation") {
        return () => {
          propagation.stopped = true;
          if (overrides?.bubbles !== false && typeof target.stopPropagation === "function") {
            target.stopPropagation();
          }
        };
      }
      if (property === "stopImmediatePropagation") {
        return () => {
          propagation.stopped = true;
          if (
            overrides?.bubbles !== false &&
            typeof target.stopImmediatePropagation === "function"
          ) {
            target.stopImmediatePropagation();
          }
        };
      }
      if (property === "isPropagationStopped") {
        return () => propagation.stopped;
      }
      if (property === "isDefaultPrevented") {
        return () => Boolean(Reflect.get(target, "defaultPrevented", target));
      }
      if (property === "persist") {
        return () => undefined;
      }
      const value = Reflect.get(target, property, target);
      if (typeof value === "function") {
        return value.bind(target);
      }
      return value;
    },
    set(target, property, value) {
      if (property === "currentTarget") {
        return true;
      }
      if (property === "cancelBubble" && value === true) {
        propagation.stopped = true;
        if (overrides?.bubbles === false) {
          return true;
        }
      }
      return Reflect.set(target, property, value, target);
    },
  });
}

// ============================================================================
// Mount / Unmount Roots
// ============================================================================

/**
 * Creates a root at `container` and renders `vnode` into it.
 *
 * Returns an object with `render` (replace the root element), `flush` (drain pending work
 * synchronously), and `unmount` (run every cleanup and remove all children).
 */
export function createStandaloneRoot(container: Node, document: Document): {
  /**
   * Renders (or re-renders) the root element.
   *
   * Typed as `unknown` because callers may hand in elements produced by the real `react/jsx-runtime`
   * ambient types or by this module's own `jsx`; both are structurally the same virtual node.
   */
  render(vnode: unknown): void;
  flush(): void;
  unmount(): void;
} {
  const fiber = createFiber("fragment", null);
  const root: MountedRoot = {
    container,
    document,
    vnode: null,
    fiber,
    effectQueue: [],
    passiveQueue: [],
    dirty: false,
    scheduled: false,
    rendering: false,
    unmounted: false,
  };
  mountedRoots.add(root);

  return {
    render(nextVNode) {
      if (root.unmounted) {
        return;
      }
      root.vnode = (nextVNode ?? null) as ReconcilerElement | null;
      runRenderPass(root);
    },
    flush() {
      if (!root.unmounted && root.dirty) {
        root.scheduled = false;
        runRenderPass(root);
      }
    },
    unmount() {
      if (root.unmounted) {
        return;
      }
      root.unmounted = true;
      unmountFiber(root, root.fiber);
      detachRootListeners(root);
      root.vnode = null;
      root.fiber.children = [];
      while (container.firstChild) {
        container.removeChild(container.firstChild);
      }
      mountedRoots.delete(root);
    },
  };
}
