/**
 * Lightweight Stateful VNode Test Harness for Offline `node --test` Suites.
 *
 * Drives functional and class React components (including `useState`, `useReducer`, `useRef`,
 * `useMemo`, `useCallback`, `useEffect`, `useSyncExternalStore`, and Error Boundary class
 * lifecycles `getDerivedStateFromProps` / `getDerivedStateFromError` / `componentDidCatch`)
 * against the virtual `PLATFORM_MODULES` `react` shim in `scripts/test-runtime.mjs` with zero
 * JSDOM or network deps.
 *
 * Enforces React's Rules of Hooks across re-renders of mounted functional component instances:
 * calling more hooks, fewer hooks, or changing hook kinds between renders throws immediately just
 * as React 19 does in the live browser.
 */

import React, { isValidElement, type ReactElement, type ReactNode } from "react";

export interface RenderedElementNode {
  readonly type: string;
  readonly props: Readonly<Record<string, any>>;
  readonly children: readonly RenderedNode[];
}

export type RenderedNode = RenderedElementNode | string;

interface InternalDispatcherHost {
  __withHookDispatcher?<T>(dispatcher: unknown, fn: () => T): T;
}

type HookKind = "state" | "reducer" | "ref" | "memo" | "effect" | "id" | "sync";

interface HookSlot {
  kind: HookKind;
  value?: any;
  deps?: readonly unknown[] | undefined;
  cleanup?: (() => void) | void;
}

interface PendingEffectEntry {
  slot: HookSlot;
  effect: () => void | (() => void);
}

interface ClassComponentInstance {
  props: Record<string, any>;
  state: Record<string, any>;
  __setStateUpdater?: (
    partial:
      | Record<string, any>
      | null
      | ((prevState: Record<string, any>, props: Record<string, any>) => Record<string, any> | null),
    callback?: () => void,
  ) => void;
  render(): ReactNode;
  componentDidCatch?(error: Error, errorInfo: { readonly componentStack: string }): void;
}

interface ClassComponentConstructor {
  new (props: Record<string, any>): ClassComponentInstance;
  readonly prototype?: { readonly isReactComponent?: unknown };
  getDerivedStateFromProps?(
    nextProps: Readonly<Record<string, any>>,
    prevState: Record<string, any>,
  ): Record<string, any> | null;
  getDerivedStateFromError?(error: unknown): Record<string, any> | null;
}

function isClassComponent(type: unknown): type is ClassComponentConstructor {
  return (
    typeof type === "function" &&
    Boolean((type as ClassComponentConstructor).prototype?.isReactComponent)
  );
}

function depsChanged(
  prevDeps: readonly unknown[] | undefined,
  nextDeps: readonly unknown[] | undefined,
): boolean {
  if (!prevDeps || !nextDeps) {
    return true;
  }
  if (prevDeps.length !== nextDeps.length) {
    return true;
  }
  for (let i = 0; i < prevDeps.length; i += 1) {
    if (!Object.is(prevDeps[i], nextDeps[i])) {
      return true;
    }
  }
  return false;
}

export interface MountedTestTree<TProps> {
  readonly root: RenderedNode | null;
  rerender(nextProps?: TProps): void;
  flushEffects(): Promise<void>;
  unmount(): void;
  findAll(predicate: (el: RenderedElementNode) => boolean): RenderedElementNode[];
  find(predicate: (el: RenderedElementNode) => boolean): RenderedElementNode | null;
  findByAttr(attrName: string, expectedValue?: unknown): RenderedElementNode | null;
  textContent(node?: RenderedNode | null): string;
}

export function mountTestComponent<TProps extends Record<string, any>>(
  Component: ((props: TProps) => ReactNode) | (new (props: TProps) => { render(): ReactNode }),
  initialProps: TProps,
): MountedTestTree<TProps> {
  let currentProps = initialProps;
  const componentHooks = new Map<string, HookSlot[]>();
  const componentHookCounts = new Map<string, number>();
  const classInstances = new Map<string, ClassComponentInstance>();
  const componentTypeIds = new WeakMap<Function, number>();
  let nextTypeId = 1;
  const pendingEffects: PendingEffectEntry[] = [];
  const storeUnsubscribers = new Map<string, Array<() => void>>();
  let currentTree: RenderedNode | null = null;
  let idCounter = 1;
  let unmounted = false;

  const reactInternal = React as unknown as InternalDispatcherHost;

  function resolveTypeToken(fn: Function): string {
    let id = componentTypeIds.get(fn);
    if (id === undefined) {
      id = nextTypeId++;
      componentTypeIds.set(fn, id);
    }
    return `${fn.name || "Component"}@${id}`;
  }

  function cleanupInstanceKey(instanceKey: string): void {
    const slots = componentHooks.get(instanceKey);
    if (slots) {
      for (const slot of slots) {
        if (typeof slot.cleanup === "function") {
          slot.cleanup();
          slot.cleanup = undefined;
        }
      }
      componentHooks.delete(instanceKey);
    }
    componentHookCounts.delete(instanceKey);
    classInstances.delete(instanceKey);
    const unsubs = storeUnsubscribers.get(instanceKey);
    if (unsubs) {
      while (unsubs.length > 0) {
        unsubs.pop()?.();
      }
      storeUnsubscribers.delete(instanceKey);
    }
  }

  function evaluateNode(
    node: ReactNode,
    pathKey: string,
    visitedKeys: Set<string>,
    stagedEffects: PendingEffectEntry[],
  ): RenderedNode | null {
    if (node === null || node === undefined || typeof node === "boolean") {
      return null;
    }
    if (typeof node === "string" || typeof node === "number") {
      return String(node);
    }
    if (Array.isArray(node)) {
      const items: RenderedNode[] = [];
      node.forEach((child, idx) => {
        const rendered = evaluateNode(child, `${pathKey}.${idx}`, visitedKeys, stagedEffects);
        if (rendered !== null) {
          items.push(rendered);
        }
      });
      return {
        type: "fragment",
        props: {},
        children: items,
      };
    }
    if (!isValidElement(node)) {
      return null;
    }

    const element = node as ReactElement<Record<string, any>>;

    if (element.type === React.Fragment) {
      const fragKey = element.key ? `${pathKey}#${element.key}` : pathKey;
      return evaluateChildrenAsContainer(
        "fragment",
        {},
        element.props.children,
        fragKey,
        visitedKeys,
        stagedEffects,
      );
    }

    if (isClassComponent(element.type)) {
      const Ctor = element.type;
      const typeToken = resolveTypeToken(Ctor as unknown as Function);
      const instanceKey = element.key
        ? `${pathKey}:${typeToken}#${element.key}`
        : `${pathKey}:${typeToken}`;
      visitedKeys.add(instanceKey);

      let instance = classInstances.get(instanceKey);
      if (!instance) {
        instance = new Ctor(element.props);
        instance.__setStateUpdater = (partial, callback) => {
          if (unmounted) {
            return;
          }
          const nextPatch =
            typeof partial === "function"
              ? partial(instance!.state, instance!.props)
              : partial;
          if (nextPatch && typeof nextPatch === "object") {
            instance!.state = { ...(instance!.state ?? {}), ...nextPatch };
            renderRoot();
          }
          callback?.();
        };
        classInstances.set(instanceKey, instance);
      } else {
        instance.props = element.props;
      }

      if (typeof Ctor.getDerivedStateFromProps === "function") {
        const derived = Ctor.getDerivedStateFromProps(element.props, instance.state);
        if (derived && typeof derived === "object") {
          instance.state = { ...(instance.state ?? {}), ...derived };
        }
      }

      const canCatchError =
        typeof Ctor.getDerivedStateFromError === "function" ||
        typeof instance.componentDidCatch === "function";

      if (!canCatchError) {
        const output = instance.render();
        return evaluateNode(output, `${instanceKey}>cls`, visitedKeys, stagedEffects);
      }

      const childVisited = new Set<string>();
      const childEffects: PendingEffectEntry[] = [];
      try {
        const output = instance.render();
        const evaluated = evaluateNode(output, `${instanceKey}>cls`, childVisited, childEffects);
        for (const k of childVisited) {
          visitedKeys.add(k);
        }
        stagedEffects.push(...childEffects);
        return evaluated;
      } catch (caught) {
        const normalizedError =
          caught instanceof Error ? caught : new Error(String(caught));
        if (typeof Ctor.getDerivedStateFromError === "function") {
          const errorPatch = Ctor.getDerivedStateFromError(caught);
          if (errorPatch && typeof errorPatch === "object") {
            instance.state = { ...(instance.state ?? {}), ...errorPatch };
          }
        }
        instance.componentDidCatch?.(normalizedError, {
          componentStack: instanceKey,
        });
        const fallbackOutput = instance.render();
        return evaluateNode(fallbackOutput, `${instanceKey}>err`, visitedKeys, stagedEffects);
      }
    }

    if (typeof element.type === "function") {
      const fn = element.type as (p: any) => ReactNode;
      const typeToken = resolveTypeToken(fn);
      const instanceKey = element.key
        ? `${pathKey}:${typeToken}#${element.key}`
        : `${pathKey}:${typeToken}`;
      visitedKeys.add(instanceKey);

      const componentLabel = fn.name || "AnonymousComponent";
      const slots = componentHooks.get(instanceKey) ?? [];
      const prevHookCount = componentHookCounts.get(instanceKey);
      componentHooks.set(instanceKey, slots);
      let cursor = 0;

      const claimHookIndex = (kind: HookKind): number => {
        const idx = cursor++;
        if (prevHookCount !== undefined && idx >= prevHookCount) {
          throw new Error(
            `Rendered more hooks than during the previous render (${componentLabel}: ${prevHookCount} -> ${idx + 1})`,
          );
        }
        const existing = slots[idx];
        if (existing && existing.kind !== kind) {
          throw new Error(
            `Hook order changed between renders (${componentLabel} hook #${idx}: ${existing.kind} -> ${kind})`,
          );
        }
        return idx;
      };

      const dispatcher = {
        useState(initial: any) {
          const idx = claimHookIndex("state");
          if (!slots[idx]) {
            const seed = typeof initial === "function" ? initial() : initial;
            slots[idx] = { kind: "state", value: seed };
          }
          const slot = slots[idx]!;
          const setState = (updater: any) => {
            if (unmounted) return;
            const nextVal = typeof updater === "function" ? updater(slot.value) : updater;
            if (!Object.is(nextVal, slot.value)) {
              slot.value = nextVal;
              renderRoot();
            }
          };
          return [slot.value, setState];
        },
        useReducer(reducer: (s: any, a: any) => any, initialArg: any, init?: (a: any) => any) {
          const idx = claimHookIndex("reducer");
          if (!slots[idx]) {
            slots[idx] = {
              kind: "reducer",
              value: init ? init(initialArg) : initialArg,
            };
          }
          const slot = slots[idx]!;
          const dispatch = (action: any) => {
            if (unmounted) return;
            const nextVal = reducer(slot.value, action);
            if (!Object.is(nextVal, slot.value)) {
              slot.value = nextVal;
              renderRoot();
            }
          };
          return [slot.value, dispatch];
        },
        useRef(initial: any) {
          const idx = claimHookIndex("ref");
          if (!slots[idx]) {
            slots[idx] = { kind: "ref", value: { current: initial } };
          }
          return slots[idx]!.value;
        },
        useMemo(factory: () => any, deps?: readonly unknown[]) {
          const idx = claimHookIndex("memo");
          const existing = slots[idx];
          if (!existing || depsChanged(existing.deps, deps)) {
            const computed = factory();
            slots[idx] = { kind: "memo", value: computed, deps };
            return computed;
          }
          return existing.value;
        },
        useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
          const idx = claimHookIndex("effect");
          const existing = slots[idx];
          if (!existing) {
            const slot: HookSlot = { kind: "effect", deps };
            slots[idx] = slot;
            stagedEffects.push({ slot, effect });
          } else if (depsChanged(existing.deps, deps)) {
            existing.deps = deps;
            stagedEffects.push({ slot: existing, effect });
          }
        },
        useId() {
          const idx = claimHookIndex("id");
          if (!slots[idx]) {
            slots[idx] = { kind: "id", value: `:ww-${idCounter++}:` };
          }
          return slots[idx]!.value;
        },
        useSyncExternalStore(
          subscribe: (cb: () => void) => () => void,
          getSnapshot: () => any,
        ) {
          const idx = claimHookIndex("sync");
          if (!slots[idx]) {
            const unsub = subscribe(() => {
              if (!unmounted) renderRoot();
            });
            const list = storeUnsubscribers.get(instanceKey) ?? [];
            list.push(unsub);
            storeUnsubscribers.set(instanceKey, list);
            slots[idx] = { kind: "sync" };
          }
          return getSnapshot();
        },
      };

      const runRender = () => fn(element.props);
      const output = reactInternal.__withHookDispatcher
        ? reactInternal.__withHookDispatcher(dispatcher, runRender)
        : runRender();

      if (prevHookCount !== undefined && cursor < prevHookCount) {
        throw new Error(
          `Rendered fewer hooks than expected (${componentLabel}: ${prevHookCount} -> ${cursor})`,
        );
      }
      componentHookCounts.set(instanceKey, cursor);

      return evaluateNode(output, `${instanceKey}>fn`, visitedKeys, stagedEffects);
    }

    if (typeof element.type === "string") {
      const domKey = element.key ? `${pathKey}#${element.key}` : pathKey;
      const { children, ...restProps } = element.props;
      return evaluateChildrenAsContainer(
        element.type,
        restProps,
        children,
        domKey,
        visitedKeys,
        stagedEffects,
      );
    }

    return null;
  }

  function evaluateChildrenAsContainer(
    tagName: string,
    props: Record<string, any>,
    rawChildren: ReactNode,
    pathKey: string,
    visitedKeys: Set<string>,
    stagedEffects: PendingEffectEntry[],
  ): RenderedElementNode {
    const flatChildren: RenderedNode[] = [];
    const appendRendered = (rendered: RenderedNode | null) => {
      if (rendered === null) return;
      if (typeof rendered !== "string" && rendered.type === "fragment") {
        for (const sub of rendered.children) {
          appendRendered(sub);
        }
      } else {
        flatChildren.push(rendered);
      }
    };

    if (Array.isArray(rawChildren)) {
      rawChildren.forEach((child, idx) => {
        appendRendered(evaluateNode(child, `${pathKey}/${idx}`, visitedKeys, stagedEffects));
      });
    } else if (rawChildren !== undefined) {
      appendRendered(evaluateNode(rawChildren, `${pathKey}/0`, visitedKeys, stagedEffects));
    }

    return {
      type: tagName,
      props,
      children: flatChildren,
    };
  }

  function renderRoot(): void {
    const visitedKeys = new Set<string>();
    const stagedEffects: PendingEffectEntry[] = [];
    const rootElement = React.createElement(Component as any, currentProps);
    currentTree = evaluateNode(rootElement, "root", visitedKeys, stagedEffects);

    const knownKeys = new Set<string>([
      ...componentHooks.keys(),
      ...classInstances.keys(),
    ]);
    for (const key of knownKeys) {
      if (!visitedKeys.has(key)) {
        cleanupInstanceKey(key);
      }
    }

    pendingEffects.push(...stagedEffects);
  }

  renderRoot();

  async function flushEffects(): Promise<void> {
    while (pendingEffects.length > 0) {
      const batch = pendingEffects.splice(0, pendingEffects.length);
      for (const item of batch) {
        if (typeof item.slot.cleanup === "function") {
          item.slot.cleanup();
          item.slot.cleanup = undefined;
        }
        item.slot.cleanup = item.effect();
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  function findAll(predicate: (el: RenderedElementNode) => boolean): RenderedElementNode[] {
    const matches: RenderedElementNode[] = [];
    const walk = (node: RenderedNode | null) => {
      if (!node || typeof node === "string") return;
      if (node.type !== "fragment" && predicate(node)) {
        matches.push(node);
      }
      for (const child of node.children) {
        walk(child);
      }
    };
    walk(currentTree);
    return matches;
  }

  function textContent(target: RenderedNode | null = currentTree): string {
    if (!target) return "";
    if (typeof target === "string") return target;
    return target.children.map((child) => textContent(child)).join("");
  }

  return {
    get root() {
      return currentTree;
    },
    rerender(nextProps?: TProps) {
      if (nextProps !== undefined) {
        currentProps = nextProps;
      }
      renderRoot();
    },
    flushEffects,
    unmount() {
      unmounted = true;
      const allKeys = new Set<string>([
        ...componentHooks.keys(),
        ...classInstances.keys(),
        ...storeUnsubscribers.keys(),
      ]);
      for (const key of allKeys) {
        cleanupInstanceKey(key);
      }
      pendingEffects.length = 0;
      currentTree = null;
    },
    findAll,
    find(predicate) {
      return findAll(predicate)[0] ?? null;
    },
    findByAttr(attrName, expectedValue) {
      return (
        findAll((el) =>
          expectedValue === undefined
            ? attrName in el.props
            : el.props[attrName] === expectedValue,
        )[0] ?? null
      );
    },
    textContent,
  };
}
