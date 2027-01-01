/**
 * Standalone Reconciler Offline Tests (`D013`, `WOS-88`).
 *
 * Exercises the zero-dependency browser JSX/hook reconciler against the hand-written fake DOM, so
 * the Code-OSS Webview renderer is proven without jsdom, npm React, or a browser.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { JSX } from "react";
import {
  Component,
  createContext,
  forwardRef,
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
} from "react";

import { createStandaloneRoot, flushPendingWork } from "../src/standalone/runtime.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

/** Depth-first tag/text snapshot of the committed DOM, for exact structural assertions. */
function treeSnapshot(container: FakeElement): string[] {
  const out: string[] = [];
  const walk = (node: FakeElement | { nodeType: number; nodeValue?: string; childNodes?: unknown[] }): void => {
    for (const child of (node.childNodes ?? []) as Array<{
      nodeType: number;
      nodeValue?: string | null;
      tagName?: string;
      childNodes?: unknown[];
    }>) {
      if (child.nodeType === 1) {
        out.push((child.tagName ?? "").toLowerCase());
        walk(child as never);
      } else if (child.nodeType === 3) {
        out.push(`#text:${child.nodeValue ?? ""}`);
      }
    }
  };
  walk(container);
  return out;
}

function setup(): {
  globals: ReturnType<typeof installFakeGlobals>;
  container: FakeElement;
  root: ReturnType<typeof createStandaloneRoot>;
} {
  const globals = installFakeGlobals();
  const container = new FakeElement("div");
  const root = createStandaloneRoot(asNode(container), asDocument(globals.document));
  return { globals, container, root };
}

function click(element: FakeElement): void {
  element.dispatchEvent(new FakeEvent("click"));
}

test("renders host elements, text children, attributes, and nesting", () => {
  const { globals, container, root } = setup();
  try {
    function App(): JSX.Element {
      return (
        <section data-view="demo" className="ww-shell">
          <h1 title="t">Hello</h1>
          <p>Body</p>
        </section>
      );
    }
    root.render(<App />);
    assert.deepEqual(treeSnapshot(container), [
      "section",
      "h1",
      "#text:Hello",
      "p",
      "#text:Body",
    ]);
    const section = container.children[0] as FakeElement;
    assert.equal(section.getAttribute("data-view"), "demo");
    assert.equal(section.getAttribute("class"), "ww-shell");
    assert.equal(section.children[0]?.getAttribute("title"), "t");
  } finally {
    globals.restore();
  }
});

test("useState updates the DOM and reuses the same DOM node", () => {
  const { globals, container, root } = setup();
  try {
    let renders = 0;
    function Counter(): JSX.Element {
      renders += 1;
      const [count, setCount] = useState(0);
      return (
        <button
          type="button"
          data-count={String(count)}
          onClick={() => setCount((prev) => prev + 1)}
        >
          increment
        </button>
      );
    }
    root.render(<Counter />);
    const button = container.children[0] as FakeElement;
    assert.equal(button.getAttribute("data-count"), "0");
    assert.equal(renders, 1);

    click(button);
    flushPendingWork();

    assert.equal(button.getAttribute("data-count"), "1");
    assert.equal(container.children[0], button, "the same DOM node must be patched in place");
    assert.equal(renders, 2);
  } finally {
    globals.restore();
  }
});

test("useReducer, useMemo, useCallback, useRef, and useId keep stable identities", () => {
  const { globals, container, root } = setup();
  try {
    const observed: {
      memo: unknown[];
      callback: unknown[];
      ref: { touches: number };
      id: string;
    } = {
      memo: [],
      callback: [],
      ref: { touches: 0 },
      id: "",
    };
    function App(): JSX.Element {
      const [count, dispatch] = useReducer((prev: number, action: number) => prev + action, 0);
      const doubled = useMemo(() => count * 2, [count]);
      const stable = useCallback(() => count, [count]);
      const ref = useRef({ touches: 0 });
      const id = useId();
      ref.current.touches += 1;
      observed.memo.push(doubled);
      observed.callback.push(stable);
      observed.ref = ref.current;
      observed.id = id;
      return (
        <div>
          <button type="button" data-doubled={String(doubled)} onClick={() => dispatch(2)}>
            add
          </button>
        </div>
      );
    }
    root.render(<App />);
    const button = (container.children[0] as FakeElement).children[0] as FakeElement;
    assert.equal(button.getAttribute("data-doubled"), "0");
    const idAfterFirstRender = observed.id;

    click(button);
    flushPendingWork();

    assert.equal(button.getAttribute("data-doubled"), "4");
    assert.equal(observed.memo.length, 2);
    assert.equal(observed.memo[1], 4);
    assert.notEqual(observed.callback[0], observed.callback[1], "useCallback with changed deps re-creates");
    assert.equal(observed.ref.touches, 2, "useRef survives re-render");
    assert.equal(observed.id, idAfterFirstRender, "useId is stable across renders");
  } finally {
    globals.restore();
  }
});

test("useEffect runs after commit and its cleanup runs on unmount; useLayoutEffect runs first", () => {
  const { globals, container, root } = setup();
  try {
    const order: string[] = [];
    function App(): JSX.Element {
      useLayoutEffect(() => {
        order.push("layout");
        return () => order.push("layout-cleanup");
      }, []);
      useEffect(() => {
        order.push("passive");
        return () => order.push("passive-cleanup");
      }, []);
      return <div>ok</div>;
    }
    root.render(<App />);
    assert.deepEqual(order, ["layout", "passive"]);

    root.unmount();
    assert.deepEqual(order, ["layout", "passive", "layout-cleanup", "passive-cleanup"]);
    assert.equal(container.childNodes.length, 0, "unmount removes every node it created");
  } finally {
    globals.restore();
  }
});

test("SVG elements are created in the SVG namespace, HTML stays in the HTML namespace", () => {
  const { globals, container, root } = setup();
  try {
    function Icon(): JSX.Element {
      return (
        <div>
          <svg viewBox="0 0 16 16" width={16} height={16}>
            <path d="M0 0L16 16" strokeWidth={2} />
            <circle cx={8} cy={8} r={4} />
          </svg>
        </div>
      );
    }
    root.render(<Icon />);
    const svg = (container.children[0] as FakeElement).children[0] as FakeElement;
    assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
    assert.equal(svg.getAttribute("viewBox"), "0 0 16 16");
    const path = svg.children[0] as FakeElement;
    const circle = svg.children[1] as FakeElement;
    assert.equal(path.namespaceURI, "http://www.w3.org/2000/svg");
    assert.equal(path.getAttribute("d"), "M0 0L16 16");
    assert.equal(path.getAttribute("stroke-width"), "2");
    assert.equal(circle.namespaceURI, "http://www.w3.org/2000/svg");
    assert.equal(circle.getAttribute("r"), "4");
  } finally {
    globals.restore();
  }
});

test("controlled inputs, selects, textareas, and contentEditable bind through the DOM", () => {
  const { globals, container, root } = setup();
  try {
    function Form(): JSX.Element {
      const [value, setValue] = useState("draft");
      return (
        <form>
          <input
            type="text"
            value={value}
            onChange={(event) => setValue(String((event.target as HTMLInputElement).value))}
          />
          <input type="checkbox" checked={value.length > 0} />
          <textarea value={value} />
          <select value="b">
            <option value="a">A</option>
            <option value="b">B</option>
          </select>
          <div contentEditable="true">editable</div>
        </form>
      );
    }
    root.render(<Form />);
    const form = container.children[0] as FakeElement;
    const input = form.children[0] as FakeElement;
    const checkbox = form.children[1] as FakeElement;
    const textarea = form.children[2] as FakeElement;
    const select = form.children[3] as FakeElement;
    const editable = form.children[4] as FakeElement;

    assert.equal(input.value, "draft");
    assert.equal(checkbox.checked, true);
    assert.equal(textarea.value, "draft");
    assert.equal(select.value, "b");
    assert.equal(editable.getAttribute("contenteditable"), "true");
  } finally {
    globals.restore();
  }
});

test("style objects apply --ww-* custom properties and kebab-case properties", () => {
  const { globals, container, root } = setup();
  try {
    function Styled(): JSX.Element {
      return (
        <div
          style={{
            "--ww-accent": "#3b82f6",
            "--wikiwiz-spine-width": "268px",
            backgroundColor: "black",
            paddingInlineStart: "4px",
          }}
        >
          styled
        </div>
      );
    }
    root.render(<Styled />);
    const div = container.children[0] as FakeElement;
    assert.equal(div.style.getPropertyValue("--ww-accent"), "#3b82f6");
    assert.equal(div.style.getPropertyValue("--wikiwiz-spine-width"), "268px");
    assert.equal(div.style.getPropertyValue("background-color"), "black");
    assert.equal(div.style.getPropertyValue("padding-inline-start"), "4px");
  } finally {
    globals.restore();
  }
});

test("delegated click events bubble from the target to an ancestor handler", () => {
  const { globals, container, root } = setup();
  try {
    const seen: string[] = [];
    function Nested(): JSX.Element {
      return (
        <div data-outer="true" onClick={() => seen.push("outer")}>
          <span data-inner="true" onClick={() => seen.push("inner")}>
            cell
          </span>
        </div>
      );
    }
    root.render(<Nested />);
    const span = (container.children[0] as FakeElement).children[0] as FakeElement;
    click(span);
    assert.deepEqual(seen, ["inner", "outer"]);
  } finally {
    globals.restore();
  }
});

test("keyed children reorder and unmount without leaking hook state", () => {
  const { globals, container, root } = setup();
  try {
    function List({ ids }: { ids: readonly string[] }): JSX.Element {
      return (
        <ul>
          {ids.map((id) => (
            <Row key={id} id={id} />
          ))}
        </ul>
      );
    }
    function Row({ id }: { id: string }): JSX.Element {
      const ref = useRef({ mounts: 0 });
      ref.current.mounts += 1;
      return (
        <li data-id={id} data-mounts={String(ref.current.mounts)}>
          {id}
        </li>
      );
    }
    const listRoot = createStandaloneRoot(
      asNode(container),
      asDocument(globals.document),
    );
    listRoot.render(<List ids={["a", "b", "c"]} />);
    const ul = container.children[0] as FakeElement;
    assert.deepEqual(
      ul.children.map((child) => child.getAttribute("data-id")),
      ["a", "b", "c"],
    );

    listRoot.render(<List ids={["c", "a"]} />);
    const reordered = container.children[0] as FakeElement;
    assert.deepEqual(
      reordered.children.map((child) => child.getAttribute("data-id")),
      ["c", "a"],
    );
    const rowA = reordered.children.find((child) => child.getAttribute("data-id") === "a");
    assert.equal(
      rowA?.getAttribute("data-mounts"),
      "2",
      "keyed row identity is preserved, so its hook state survives the reorder",
    );
  } finally {
    globals.restore();
  }
});

test("class error boundaries catch render throws and render their fallback", () => {
  const { globals, container } = setup();
  try {
    const caught: unknown[] = [];
    class Boundary extends Component<{ children?: unknown }, { failed: boolean }> {
      constructor(props: { children?: unknown }) {
        super(props);
        this.state = { failed: false };
      }
      static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
      }
      override componentDidCatch(error: unknown): void {
        caught.push(error);
      }
      override render(): JSX.Element {
        if (this.state.failed) {
          return <div data-fallback="true">recovered</div>;
        }
        return <>{this.props.children}</>;
      }
    }

    function Exploding(): JSX.Element {
      throw new Error("boom");
    }

    const boundaryRoot = createStandaloneRoot(
      asNode(container),
      asDocument(globals.document),
    );
    boundaryRoot.render(
      <Boundary>
        <Exploding />
      </Boundary>,
    );
    flushPendingWork();

    const rendered = container.children[0] as FakeElement;
    assert.equal(rendered.getAttribute("data-fallback"), "true");
    assert.equal(rendered.textContent, "recovered");
    assert.equal(caught.length, 1);
    assert.match(String((caught[0] as Error).message), /boom/u);
  } finally {
    globals.restore();
  }
});

test("context providers, memo, and forwardRef thread values and refs through", () => {
  const { globals, container, root } = setup();
  try {
    const Theme = createContext("light");
    const Fancy = memo(forwardRef<HTMLDivElement, { label: string }>(({ label }, ref) => (
      <div ref={ref} data-label={label}>
        {label}
      </div>
    )));

    function Leaf(): JSX.Element {
      const theme = useContext(Theme);
      return <span data-theme={theme}>leaf</span>;
    }

    let capturedRef: { current: unknown } | null = null;

    function App(): JSX.Element {
      const ref = useRef<HTMLDivElement | null>(null);
      capturedRef = ref;
      return (
        <Theme value="dark">
          <section>
            <Leaf />
            <Fancy ref={ref} label="memo" />
          </section>
        </Theme>
      );
    }

    root.render(<App />);
    const section = container.children[0] as FakeElement;
    assert.equal(section.children[0]?.getAttribute("data-theme"), "dark");
    const fancy = section.children[1] as FakeElement;
    assert.equal(fancy.getAttribute("data-label"), "memo");
    // `capturedRef` is assigned during render; TS cannot narrow across that closure boundary.
    const observedRef = capturedRef as unknown as { current: unknown } | null;
    assert.equal(observedRef?.current, fancy);
  } finally {
    globals.restore();
  }
});

test("useSyncExternalStore re-renders when the store notifies", () => {
  const { globals, container, root } = setup();
  try {
    let value = "one";
    const listeners = new Set<() => void>();
    const store = {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot() {
        return value;
      },
      set(next: string) {
        value = next;
        for (const listener of [...listeners]) {
          listener();
        }
      },
    };

    function Reader(): JSX.Element {
      const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
      return <div data-value={snapshot}>read</div>;
    }

    root.render(<Reader />);
    assert.equal((container.children[0] as FakeElement).getAttribute("data-value"), "one");
    store.set("two");
    flushPendingWork();
    assert.equal((container.children[0] as FakeElement).getAttribute("data-value"), "two");
  } finally {
    globals.restore();
  }
});

test("hook-order violations are caught by the reconciler instead of corrupting slots", () => {
  const { globals, container } = setup();
  try {
    class Boundary extends Component<{ children?: unknown }, { message: string | null }> {
      constructor(props: { children?: unknown }) {
        super(props);
        this.state = { message: null };
      }
      static getDerivedStateFromError(error: unknown): { message: string } {
        return { message: error instanceof Error ? error.message : String(error) };
      }
      override render(): JSX.Element {
        if (this.state.message !== null) {
          return <div data-hook-error="true">{this.state.message}</div>;
        }
        return <>{this.props.children}</>;
      }
    }

    // Illegal on purpose: the second hook only exists on the second render.
    function Conditional(): JSX.Element {
      const [expanded, setExpanded] = useState(false);
      if (expanded) {
        useState("extra");
        return <div data-expanded="true">expanded</div>;
      }
      return (
        <button type="button" onClick={() => setExpanded(true)}>
          expand
        </button>
      );
    }

    const hookRoot = createStandaloneRoot(asNode(container), asDocument(globals.document));
    hookRoot.render(
      <Boundary>
        <Conditional />
      </Boundary>,
    );
    const button = (container.children[0] as FakeElement) ?? null;
    assert.ok(button);
    click(button as FakeElement);
    flushPendingWork();

    const errored = container.children[0] as FakeElement;
    assert.equal(errored.getAttribute("data-hook-error"), "true");
    assert.match(errored.textContent, /rendered 2 hooks but 1 on the previous render/u);
    assert.match(errored.textContent, /Declare every hook unconditionally/u);
  } finally {
    globals.restore();
  }
});

test("synchronizes <select value={...}> after <option> children mount and update (real HTMLSelectElement semantics)", () => {
  const { globals, container, root } = setup();
  try {
    // Emulate real browser HTMLSelectElement: setting `select.value = x` BEFORE `<option value="x">`
    // is mounted in `select.children` fails and resets to index 0 (`"note"`).
    const origCreateElement = globals.document.createElement.bind(globals.document);
    globals.document.createElement = (tagName: string): FakeElement => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === "select") {
        let selectedVal = "";
        Object.defineProperty(el, "value", {
          configurable: true,
          enumerable: true,
          get() {
            const matchesSelected =
              selectedVal !== "" &&
              el.children.some(
                (c) => c.tagName === "OPTION" && c.getAttribute("value") === selectedVal,
              );
            if (matchesSelected) return selectedVal;
            const firstOpt = el.children.find((c) => c.tagName === "OPTION");
            return firstOpt?.getAttribute("value") ?? "";
          },
          set(next: unknown) {
            const candidate = String(next ?? "");
            const exists = el.children.some(
              (c) => c.tagName === "OPTION" && c.getAttribute("value") === candidate,
            );
            selectedVal = exists ? candidate : "";
          },
        });
      }
      return el;
    };

    function SelectDemo({ asyncLoaded }: { readonly asyncLoaded: boolean }): JSX.Element {
      return (
        <select value="decision">
          <option value="note">Working note</option>
          {asyncLoaded ? <option value="decision">Decision</option> : null}
        </select>
      );
    }

    // 1. Mount when all options are already present: must select `"decision"`, NOT `"note"`!
    root.render(<SelectDemo asyncLoaded />);
    const selectEl = container.children[0] as FakeElement & { value?: string };
    assert.equal(selectEl.value, "decision");

    // 2. Async option list arrival while `value` prop stays `"decision"`: must select `"decision"` once mounted!
    root.render(<SelectDemo asyncLoaded={false} />);
    assert.equal(selectEl.value, "note");
    root.render(<SelectDemo asyncLoaded />);
    assert.equal(selectEl.value, "decision");
  } finally {
    globals.restore();
  }
});

test("preserves case-sensitive SVG attributes (viewBox, preserveAspectRatio, refX/refY, markerWidth/Height)", () => {
  const { globals, container, root } = setup();
  try {
    const svgProps: Record<string, unknown> = {
      viewBox: "0 0 24 24",
      preserveAspectRatio: "xMidYMid meet",
      width: "14",
      height: "14",
    };
    const markerProps: Record<string, unknown> = {
      id: "arrow",
      markerWidth: "6",
      markerHeight: "6",
      refX: "4",
      refY: "2",
      markerUnits: "strokeWidth",
    };
    root.render(
      <svg {...svgProps}>
        <defs>
          <marker {...markerProps}>
            <path d="M0 0 L6 3 L0 6 Z" />
          </marker>
        </defs>
        <circle cx="12" cy="12" r="3" />
      </svg>,
    );
    flushPendingWork();

    const svg = container.querySelector("svg") as FakeElement | null;
    assert.ok(svg, "svg element must mount");
    assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
    assert.equal(svg.getAttribute("view-box"), null, "viewBox must never be kebab-cased into view-box");
    assert.equal(svg.getAttribute("preserveAspectRatio"), "xMidYMid meet");

    const marker = container.querySelector("marker") as FakeElement | null;
    assert.ok(marker, "marker element must mount");
    assert.equal(marker.getAttribute("markerWidth"), "6");
    assert.equal(marker.getAttribute("markerHeight"), "6");
    assert.equal(marker.getAttribute("refX"), "4");
    assert.equal(marker.getAttribute("refY"), "2");
    assert.equal(marker.getAttribute("markerUnits"), "strokeWidth");
  } finally {
    globals.restore();
  }
});

test("re-rendering a function component with sibling host nodes does not detach or reinsert unchanged DOM nodes", () => {
  const { globals, container, root } = setup();
  try {
    function Spine({ count }: { readonly count: number }): JSX.Element {
      return (
        <aside data-spine="true">
          <button type="button" data-run-count={String(count)}>
            Run
          </button>
        </aside>
      );
    }

    function Shell({ count }: { readonly count: number }): JSX.Element {
      return (
        <div className="shell-column">
          <div className="drag-clearance" />
          <Spine count={count} />
        </div>
      );
    }

    root.render(<Shell count={0} />);
    flushPendingWork();

    const column = container.children[0] as FakeElement;
    assert.ok(column && column.getAttribute("class") === "shell-column", "host parent must mount");
    const clearanceBefore = column.children[0];
    const spineBefore = column.children[1];
    assert.ok(clearanceBefore && spineBefore);

    let removeCalls = 0;
    let insertCalls = 0;
    const origRemoveChild = column.removeChild.bind(column);
    const origInsertBefore = column.insertBefore.bind(column);
    column.removeChild = ((node: FakeElement) => {
      removeCalls += 1;
      return origRemoveChild(node);
    }) as typeof column.removeChild;
    column.insertBefore = ((node: FakeElement, ref: FakeElement | null) => {
      insertCalls += 1;
      return origInsertBefore(node, ref);
    }) as typeof column.insertBefore;

    root.render(<Shell count={1} />);
    flushPendingWork();

    assert.equal(removeCalls, 0, "unchanged sibling DOM nodes must never be detached during re-render");
    assert.equal(insertCalls, 0, "unchanged sibling DOM nodes must never be reinserted during re-render");
    assert.equal(column.children[0], clearanceBefore);
    assert.equal(column.children[1], spineBefore);
    assert.equal(
      (container.querySelector("button") as FakeElement | null)?.getAttribute("data-run-count"),
      "1",
    );
  } finally {
    globals.restore();
  }
});

// ============================================================================
// Event Delegation Regression Tests (WOS-127)
// ============================================================================

function mouseBoundaryEvent(
  type: "mouseover" | "mouseout" | "pointerover" | "pointerout",
  relatedTarget: FakeElement | null,
): FakeEvent {
  const event = new FakeEvent(type, {}, true);
  Object.assign(event, { relatedTarget });
  return event;
}

function listenerTypes(element: FakeElement): string[] {
  return element.listenerMap.map((entry) => entry.type).sort();
}

test("dispatches canonical multi-word camelCase and single-word JSX events with native getters intact", () => {
  const { globals, container, root } = setup();
  try {
    const fired: string[] = [];
    const extraHandlers: Record<string, (event: unknown) => void> = {
      onKeyPress: () => fired.push("keypress"),
      onContextMenu: () => fired.push("contextmenu"),
      onPointerDown: () => fired.push("pointerdown"),
      onPointerUp: () => fired.push("pointerup"),
      onPointerMove: () => fired.push("pointermove"),
      onPointerCancel: () => fired.push("pointercancel"),
      onTouchStart: () => fired.push("touchstart"),
      onTouchMove: () => fired.push("touchmove"),
      onTouchEnd: () => fired.push("touchend"),
      onTouchCancel: () => fired.push("touchcancel"),
      onDragStart: () => fired.push("dragstart"),
      onDragOver: () => fired.push("dragover"),
      onDragEnter: () => fired.push("dragenter"),
      onDragLeave: () => fired.push("dragleave"),
      onDragEnd: () => fired.push("dragend"),
      onDrop: () => fired.push("drop"),
      onCompositionStart: () => fired.push("compositionstart"),
      onCompositionUpdate: () => fired.push("compositionupdate"),
      onCompositionEnd: () => fired.push("compositionend"),
      onAnimationEnd: () => fired.push("animationend"),
      onTransitionEnd: () => fired.push("transitionend"),
      onWheel: () => fired.push("wheel"),
      onCopy: () => fired.push("copy"),
      onCut: () => fired.push("cut"),
      onPaste: () => fired.push("paste"),
    };

    root.render(
      <div
        onClick={() => fired.push("click")}
        onDoubleClick={() => fired.push("dblclick")}
        onMouseDown={(event) => fired.push(`mousedown:${event.button}:${event.clientX}`)}
        onMouseUp={() => fired.push("mouseup")}
        onMouseMove={() => fired.push("mousemove")}
        onKeyDown={(event) => {
          event.preventDefault();
          fired.push(`keydown:${event.key}:meta=${event.metaKey}:ctrl=${event.ctrlKey}`);
        }}
        onKeyUp={(event) => fired.push(`keyup:${event.key}`)}
        onSubmit={(event) => {
          event.preventDefault();
          fired.push("submit");
        }}
        {...extraHandlers}
      />,
    );

    const el = container.children[0] as FakeElement;
    const keyDown = new FakeEvent("keydown", { key: "Enter", metaKey: true, ctrlKey: false });
    el.dispatchEvent(keyDown);
    assert.equal(keyDown.defaultPrevented, true, "preventDefault must apply to the underlying event");
    el.dispatchEvent(new FakeEvent("keyup", { key: "Enter" }));
    el.dispatchEvent(new FakeEvent("mousedown", { button: 2, clientX: 42 }));
    el.dispatchEvent(new FakeEvent("mouseup"));
    el.dispatchEvent(new FakeEvent("mousemove"));
    el.dispatchEvent(new FakeEvent("dblclick"));
    el.dispatchEvent(new FakeEvent("click"));
    el.dispatchEvent(new FakeEvent("submit"));

    for (const nativeType of [
      "keypress",
      "contextmenu",
      "pointerdown",
      "pointerup",
      "pointermove",
      "pointercancel",
      "touchstart",
      "touchmove",
      "touchend",
      "touchcancel",
      "dragstart",
      "dragover",
      "dragenter",
      "dragleave",
      "dragend",
      "drop",
      "compositionstart",
      "compositionupdate",
      "compositionend",
      "animationend",
      "transitionend",
      "wheel",
      "copy",
      "cut",
      "paste",
    ]) {
      el.dispatchEvent(new FakeEvent(nativeType));
    }

    assert.deepEqual(fired, [
      "keydown:Enter:meta=true:ctrl=false",
      "keyup:Enter",
      "mousedown:2:42",
      "mouseup",
      "mousemove",
      "dblclick",
      "click",
      "submit",
      "keypress",
      "contextmenu",
      "pointerdown",
      "pointerup",
      "pointermove",
      "pointercancel",
      "touchstart",
      "touchmove",
      "touchend",
      "touchcancel",
      "dragstart",
      "dragover",
      "dragenter",
      "dragleave",
      "dragend",
      "drop",
      "compositionstart",
      "compositionupdate",
      "compositionend",
      "animationend",
      "transitionend",
      "wheel",
      "copy",
      "cut",
      "paste",
    ]);
  } finally {
    globals.restore();
  }
});

test("maps onChange to live input for text-like inputs and textarea without double-firing on native change", () => {
  const { globals, container, root } = setup();
  try {
    const events: string[] = [];
    function Editor(): JSX.Element {
      const [query, setQuery] = useState("");
      return (
        <div data-query={query}>
          <input
            data-kind="omitted"
            value={query}
            onChange={(event) => {
              const value = String(event.currentTarget.value);
              const syntheticType = (event as unknown as { type: string }).type;
              events.push(`omitted:${syntheticType}:${value}`);
              setQuery(value);
            }}
          />
          <input
            type="search"
            data-kind="search"
            onChange={(event) => events.push(`search:${event.currentTarget.value}`)}
          />
          <input
            type="number"
            data-kind="number"
            onChange={(event) => events.push(`number:${event.currentTarget.value}`)}
          />
          <input
            type="email"
            data-kind="email"
            onChange={(event) => events.push(`email:${event.currentTarget.value}`)}
          />
          <input
            type="password"
            data-kind="password"
            onChange={(event) => events.push(`password:${event.currentTarget.value}`)}
          />
          <input
            type="url"
            data-kind="url"
            onChange={(event) => events.push(`url:${event.currentTarget.value}`)}
          />
          <input
            type="tel"
            data-kind="tel"
            onChange={(event) => events.push(`tel:${event.currentTarget.value}`)}
          />
          <input
            type="range"
            data-kind="range"
            onChange={(event) => events.push(`range:${event.currentTarget.value}`)}
          />
          <textarea
            data-kind="textarea"
            onChange={(event) => events.push(`textarea:${event.currentTarget.value}`)}
          />
        </div>
      );
    }

    root.render(<Editor />);
    assert.deepEqual(listenerTypes(container), ["input"], "text-like controls only attach delegated input");

    const wrapper = container.children[0] as FakeElement;
    const omitted = wrapper.querySelector('input[data-kind="omitted"]') as FakeElement;
    omitted.value = "a";
    omitted.dispatchEvent(new FakeEvent("input"));
    flushPendingWork();
    omitted.value = "ab";
    omitted.dispatchEvent(new FakeEvent("input"));
    // Browser emits `change` on blur with the same value — must not double-fire.
    omitted.dispatchEvent(new FakeEvent("change"));
    flushPendingWork();
    assert.equal(wrapper.getAttribute("data-query"), "ab");

    for (const [kind, sample] of [
      ["search", "wiki"],
      ["number", "42"],
      ["email", "a@b.co"],
      ["password", "secret"],
      ["url", "https://example.com"],
      ["tel", "555"],
      ["range", "75"],
    ] as const) {
      const input = wrapper.querySelector(`input[data-kind="${kind}"]`) as FakeElement;
      input.value = sample;
      input.dispatchEvent(new FakeEvent("input"));
      input.dispatchEvent(new FakeEvent("change"));
    }

    const textarea = wrapper.querySelector('textarea[data-kind="textarea"]') as FakeElement;
    textarea.value = "hello";
    textarea.dispatchEvent(new FakeEvent("input"));
    textarea.dispatchEvent(new FakeEvent("change"));

    assert.deepEqual(events, [
      "omitted:change:a",
      "omitted:change:ab",
      "search:wiki",
      "number:42",
      "email:a@b.co",
      "password:secret",
      "url:https://example.com",
      "tel:555",
      "range:75",
      "textarea:hello",
    ]);
  } finally {
    globals.restore();
  }
});

test("keeps onChange bound to change for select, checkbox, radio, and file inputs, and updates when input type changes", () => {
  const { globals, container, root } = setup();
  try {
    const events: string[] = [];
    function Controls({ mode }: { readonly mode: "checkbox" | "text" }): JSX.Element {
      return (
        <div>
          <select onChange={(event) => events.push(`select:${event.currentTarget.value}`)}>
            <option value="a">A</option>
            <option value="b">B</option>
          </select>
          <input
            type="checkbox"
            data-kind="checkbox"
            onChange={(event) => events.push(`checkbox:${event.currentTarget.checked}`)}
          />
          <input
            type="radio"
            data-kind="radio"
            onChange={(event) => events.push(`radio:${event.currentTarget.checked}`)}
          />
          <input
            type="file"
            data-kind="file"
            onChange={() => events.push("file")}
          />
          <input
            type={mode}
            data-kind="dynamic"
            onChange={(event) => events.push(`dynamic:${mode}:${event.currentTarget.value}`)}
          />
        </div>
      );
    }

    root.render(<Controls mode="checkbox" />);
    assert.deepEqual(listenerTypes(container), ["change"]);

    const select = container.querySelector("select") as FakeElement;
    select.value = "b";
    select.dispatchEvent(new FakeEvent("input"));
    select.dispatchEvent(new FakeEvent("change"));

    const checkbox = container.querySelector('input[data-kind="checkbox"]') as FakeElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new FakeEvent("input"));
    checkbox.dispatchEvent(new FakeEvent("change"));

    const radio = container.querySelector('input[data-kind="radio"]') as FakeElement;
    radio.checked = true;
    radio.dispatchEvent(new FakeEvent("change"));

    const file = container.querySelector('input[data-kind="file"]') as FakeElement;
    file.dispatchEvent(new FakeEvent("change"));

    assert.deepEqual(events, ["select:b", "checkbox:true", "radio:true", "file"]);

    root.render(<Controls mode="text" />);
    assert.deepEqual(listenerTypes(container), ["change", "input"]);
    const dynamic = container.querySelector('input[data-kind="dynamic"]') as FakeElement;
    dynamic.value = "now-text";
    dynamic.dispatchEvent(new FakeEvent("input"));
    dynamic.dispatchEvent(new FakeEvent("change"));
    assert.equal(events.at(-1), "dynamic:text:now-text");
    assert.equal(events.length, 5);
  } finally {
    globals.restore();
  }
});

test("supports coexisting onInput + onChange and container-level form onChange without double-firing", () => {
  const { globals, container, root } = setup();
  try {
    const log: string[] = [];
    root.render(
      <form
        onInput={() => log.push("form:input")}
        onChange={(event) => log.push(`form:change:${(event.target as unknown as FakeElement).getAttribute("data-id")}`)}
      >
        <input
          type="text"
          data-id="text"
          onInput={(event) => {
            log.push(`input:onInput:${(event as unknown as { type: string }).type}`);
            event.stopPropagation();
          }}
          onChange={(event) => {
            log.push(`input:onChange:${(event as unknown as { type: string }).type}`);
          }}
        />
        <select data-id="select">
          <option value="x">X</option>
        </select>
      </form>,
    );

    const input = container.querySelector('input[data-id="text"]') as FakeElement;
    input.value = "hi";
    input.dispatchEvent(new FakeEvent("input"));
    input.dispatchEvent(new FakeEvent("change"));

    const select = container.querySelector('select[data-id="select"]') as FakeElement;
    select.dispatchEvent(new FakeEvent("change"));

    assert.deepEqual(log, [
      "input:onInput:input",
      // stopPropagation on onInput blocks form:input, not the separate synthetic onChange.
      "input:onChange:change",
      "form:change:text",
      "form:change:select",
    ]);
  } finally {
    globals.restore();
  }
});

test("dispatches onMouseEnter/onMouseLeave and onPointerEnter/onPointerLeave across boundaries without re-firing inside a parent", () => {
  const { globals, container, root } = setup();
  try {
    const log: string[] = [];
    const pointerProps: Record<string, (event: unknown) => void> = {
      onPointerEnter: (event) => {
        const e = event as { type: string; bubbles: boolean };
        log.push(`p:${e.type}:bubbles=${e.bubbles}`);
      },
      onPointerLeave: (event) => {
        const e = event as { type: string; bubbles: boolean };
        log.push(`p:${e.type}:bubbles=${e.bubbles}`);
      },
    };
    const overProps: Record<string, (event: unknown) => void> = {
      onMouseOver: (event) => {
        const e = event as { stopPropagation(): void };
        log.push("child1:mouseover");
        e.stopPropagation();
      },
    };
    const parentOverProps: Record<string, () => void> = {
      onMouseOver: () => log.push("parent:mouseover"),
    };

    root.render(
      <div data-id="outside">
        <div
          data-id="parent"
          onMouseEnter={(event) => {
            const e = event as unknown as { type: string; bubbles: boolean; target: unknown; currentTarget: unknown };
            assert.equal(e.target, e.currentTarget, "mouseenter target equals currentTarget");
            assert.equal(e.bubbles, false);
            log.push(`parent:${e.type}`);
          }}
          onMouseLeave={(event) => {
            const e = event as unknown as { type: string; bubbles: boolean };
            assert.equal(e.bubbles, false);
            log.push(`parent:${e.type}`);
          }}
          {...parentOverProps}
          {...pointerProps}
        >
          <span
            data-id="child1"
            onMouseEnter={() => log.push("child1:mouseenter")}
            onMouseLeave={() => log.push("child1:mouseleave")}
            {...overProps}
          >
            one
          </span>
          <span
            data-id="child2"
            onMouseEnter={() => log.push("child2:mouseenter")}
            onMouseLeave={() => log.push("child2:mouseleave")}
          >
            two
          </span>
        </div>
      </div>,
    );

    const outside = container.querySelector('div[data-id="outside"]') as FakeElement;
    const parent = container.querySelector('div[data-id="parent"]') as FakeElement;
    const child1 = container.querySelector('span[data-id="child1"]') as FakeElement;
    const child2 = container.querySelector('span[data-id="child2"]') as FakeElement;

    // 1. Enter child1 from outside: outer-to-inner; mouseover stopPropagation does not block mouseenter.
    child1.dispatchEvent(mouseBoundaryEvent("mouseover", outside));
    assert.deepEqual(log, ["child1:mouseover", "parent:mouseenter", "child1:mouseenter"]);

    // 2. Move between sibling children: parent must NOT leave or re-enter.
    log.length = 0;
    child1.dispatchEvent(mouseBoundaryEvent("mouseout", child2));
    child2.dispatchEvent(mouseBoundaryEvent("mouseover", child1));
    assert.deepEqual(log, ["child1:mouseleave", "parent:mouseover", "child2:mouseenter"]);

    // 3. Move from child2 back onto parent padding: parent must NOT leave or re-enter.
    log.length = 0;
    child2.dispatchEvent(mouseBoundaryEvent("mouseout", parent));
    parent.dispatchEvent(mouseBoundaryEvent("mouseover", child2));
    assert.deepEqual(log, ["child2:mouseleave", "parent:mouseover"]);

    // 4. Leave parent to null (outside viewport): parent leaves.
    log.length = 0;
    parent.dispatchEvent(mouseBoundaryEvent("mouseout", null));
    assert.deepEqual(log, ["parent:mouseleave"]);

    // 5. Enter child2 from null then leave to outside: leave runs inner-to-outer.
    log.length = 0;
    child2.dispatchEvent(mouseBoundaryEvent("mouseover", null));
    child2.dispatchEvent(mouseBoundaryEvent("mouseout", outside));
    assert.deepEqual(log, [
      "parent:mouseover",
      "parent:mouseenter",
      "child2:mouseenter",
      "child2:mouseleave",
      "parent:mouseleave",
    ]);

    // 6. Pointer enter/leave boundary checks.
    log.length = 0;
    child1.dispatchEvent(mouseBoundaryEvent("pointerover", outside));
    child1.dispatchEvent(mouseBoundaryEvent("pointerout", child2));
    child2.dispatchEvent(mouseBoundaryEvent("pointerover", child1));
    child2.dispatchEvent(mouseBoundaryEvent("pointerout", outside));
    assert.deepEqual(log, ["p:pointerenter:bubbles=false", "p:pointerleave:bubbles=false"]);
  } finally {
    globals.restore();
  }
});

test("delegates onFocus/onBlur via focusin/focusout with synthetic types and stopPropagation", () => {
  const { globals, container, root } = setup();
  try {
    const log: string[] = [];
    root.render(
      <div
        onFocus={(event) => log.push(`parent:${(event as unknown as { type: string }).type}`)}
        onBlur={(event) => log.push(`parent:${(event as unknown as { type: string }).type}`)}
      >
        <input
          data-id="a"
          onFocus={(event) => log.push(`a:${(event as unknown as { type: string }).type}`)}
          onBlur={(event) => log.push(`a:${(event as unknown as { type: string }).type}`)}
        />
        <input
          data-id="b"
          onFocus={(event) => {
            log.push(`b:${(event as unknown as { type: string }).type}`);
            event.stopPropagation();
          }}
        />
      </div>,
    );

    const a = container.querySelector('input[data-id="a"]') as FakeElement;
    const b = container.querySelector('input[data-id="b"]') as FakeElement;
    a.dispatchEvent(new FakeEvent("focusin", {}, true));
    a.dispatchEvent(new FakeEvent("focusout", {}, true));
    b.dispatchEvent(new FakeEvent("focusin", {}, true));

    assert.deepEqual(log, ["a:focus", "parent:focus", "a:blur", "parent:blur", "b:focus"]);
  } finally {
    globals.restore();
  }
});

test("attaches non-bubbling direct events like onScroll without bubbling or leaking listeners", () => {
  const { globals, container, root } = setup();
  try {
    const calls: string[] = [];
    function Scroller({ tag, enabled }: { readonly tag: string; readonly enabled: boolean }): JSX.Element {
      const parentProps = { onScroll: () => calls.push(`parent:${tag}`) } as Record<string, unknown>;
      const childProps = enabled
        ? ({ onScroll: () => calls.push(`child:${tag}`) } as Record<string, unknown>)
        : {};
      return (
        <div data-id="parent" {...parentProps}>
          <div data-id="child" {...childProps} />
        </div>
      );
    }

    root.render(<Scroller tag="v1" enabled={true} />);
    assert.deepEqual(listenerTypes(container), [], "scroll must not attach to container");
    const parent = container.querySelector('div[data-id="parent"]') as FakeElement;
    const child = container.querySelector('div[data-id="child"]') as FakeElement;
    assert.deepEqual(listenerTypes(child), ["scroll"]);

    child.dispatchEvent(new FakeEvent("scroll", {}, false));
    assert.deepEqual(calls, ["child:v1"]);

    // Updating closure reuses the single direct listener on the element.
    root.render(<Scroller tag="v2" enabled={true} />);
    assert.deepEqual(listenerTypes(child), ["scroll"]);
    child.dispatchEvent(new FakeEvent("scroll", {}, false));
    assert.deepEqual(calls, ["child:v1", "child:v2"]);

    // Removing the prop detaches the direct listener immediately.
    root.render(<Scroller tag="v3" enabled={false} />);
    assert.deepEqual(listenerTypes(child), []);
    child.dispatchEvent(new FakeEvent("scroll", {}, false));
    assert.deepEqual(calls, ["child:v1", "child:v2"]);

    // Unmounting detaches remaining direct listeners.
    assert.deepEqual(listenerTypes(parent), ["scroll"]);
    root.unmount();
    assert.deepEqual(listenerTypes(parent), []);
    parent.dispatchEvent(new FakeEvent("scroll", {}, false));
    assert.deepEqual(calls, ["child:v1", "child:v2"]);
  } finally {
    globals.restore();
  }
});

test("preserves currentTarget, stopPropagation, isPropagationStopped, isDefaultPrevented, and nativeEvent", () => {
  const { globals, container, root } = setup();
  try {
    const observed: Array<{
      who: string;
      currentTarget: unknown;
      target: unknown;
      nativeEvent: unknown;
      stoppedBefore: boolean;
      stoppedAfter: boolean;
      preventedAfter: boolean;
    }> = [];
    let stopChild = false;

    function Nested(): JSX.Element {
      return (
        <div
          data-id="outer"
          onClick={(event) => {
            const e = event as unknown as {
              currentTarget: unknown;
              target: unknown;
              nativeEvent: unknown;
              isPropagationStopped(): boolean;
              isDefaultPrevented(): boolean;
              persist(): void;
            };
            e.persist();
            observed.push({
              who: "outer",
              currentTarget: e.currentTarget,
              target: e.target,
              nativeEvent: e.nativeEvent,
              stoppedBefore: e.isPropagationStopped(),
              stoppedAfter: e.isPropagationStopped(),
              preventedAfter: e.isDefaultPrevented(),
            });
          }}
        >
          <button
            type="button"
            data-id="inner"
            onClick={(event) => {
              const e = event as unknown as {
                currentTarget: unknown;
                target: unknown;
                nativeEvent: unknown;
                stopPropagation(): void;
                preventDefault(): void;
                isPropagationStopped(): boolean;
                isDefaultPrevented(): boolean;
              };
              const stoppedBefore = e.isPropagationStopped();
              if (stopChild) {
                e.stopPropagation();
                e.preventDefault();
              }
              observed.push({
                who: "inner",
                currentTarget: e.currentTarget,
                target: e.target,
                nativeEvent: e.nativeEvent,
                stoppedBefore,
                stoppedAfter: e.isPropagationStopped(),
                preventedAfter: e.isDefaultPrevented(),
              });
            }}
          >
            tap
          </button>
        </div>
      );
    }

    root.render(<Nested />);
    const outer = container.querySelector('div[data-id="outer"]') as FakeElement;
    const inner = container.querySelector('button[data-id="inner"]') as FakeElement;

    const first = new FakeEvent("click");
    inner.dispatchEvent(first);
    assert.equal(observed.length, 2);
    assert.equal(observed[0]?.who, "inner");
    assert.equal(observed[0]?.currentTarget, inner);
    assert.equal(observed[0]?.target, inner);
    assert.equal(observed[0]?.nativeEvent, first);
    assert.equal(observed[1]?.who, "outer");
    assert.equal(observed[1]?.currentTarget, outer);
    assert.equal(observed[1]?.target, inner);

    observed.length = 0;
    stopChild = true;
    const second = new FakeEvent("click");
    inner.dispatchEvent(second);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]?.stoppedBefore, false);
    assert.equal(observed[0]?.stoppedAfter, true);
    assert.equal(observed[0]?.preventedAfter, true);
    assert.equal(second.cancelBubble, true);
    assert.equal(second.defaultPrevented, true);
  } finally {
    globals.restore();
  }
});

test("cleans up removed handlers on re-render and releases delegated listeners on subtree and root unmount", () => {
  const { globals, container, root } = setup();
  try {
    const calls: string[] = [];
    function Panel({
      withKeyDown,
      showChild,
      version,
    }: {
      readonly withKeyDown: boolean;
      readonly showChild: boolean;
      readonly version: number;
    }): JSX.Element {
      return (
        <div
          data-id="panel"
          onClick={() => calls.push(`click:${version}`)}
          {...(withKeyDown ? { onKeyDown: () => calls.push(`keydown:${version}`) } : {})}
        >
          {showChild ? (
            <span
              data-id="hover"
              onMouseEnter={() => calls.push(`enter:${version}`)}
              onMouseLeave={() => calls.push(`leave:${version}`)}
            />
          ) : null}
        </div>
      );
    }

    root.render(<Panel withKeyDown={true} showChild={true} version={1} />);
    assert.deepEqual(listenerTypes(container), ["click", "keydown", "mouseout", "mouseover"]);

    // Repeated re-renders never duplicate listeners.
    root.render(<Panel withKeyDown={true} showChild={true} version={2} />);
    root.render(<Panel withKeyDown={true} showChild={true} version={3} />);
    assert.deepEqual(listenerTypes(container), ["click", "keydown", "mouseout", "mouseover"]);

    const panel = container.querySelector('div[data-id="panel"]') as FakeElement;
    // Removing onKeyDown while keeping onClick must not retain a stale handler or container listener.
    root.render(<Panel withKeyDown={false} showChild={true} version={4} />);
    assert.deepEqual(listenerTypes(container), ["click", "mouseout", "mouseover"]);
    panel.dispatchEvent(new FakeEvent("keydown", { key: "a" }));
    panel.dispatchEvent(new FakeEvent("click"));
    assert.deepEqual(calls, ["click:4"]);

    // Unmounting the hovering child releases mouseover/mouseout container listeners.
    root.render(<Panel withKeyDown={false} showChild={false} version={5} />);
    assert.deepEqual(listenerTypes(container), ["click"]);

    // Unmounting the root leaves zero listeners on the container.
    root.unmount();
    assert.deepEqual(listenerTypes(container), []);

    // Mounting a fresh root on the same container works and refcounts cleanly with a second root.
    const rootA = createStandaloneRoot(asNode(container), asDocument(globals.document));
    const rootB = createStandaloneRoot(asNode(container), asDocument(globals.document));
    rootA.render(<button type="button" onClick={() => calls.push("A")} />);
    rootB.render(<button type="button" onClick={() => calls.push("B")} />);
    assert.deepEqual(listenerTypes(container), ["click"]);
    rootA.unmount();
    assert.deepEqual(listenerTypes(container), ["click"]);
    rootB.unmount();
    assert.deepEqual(listenerTypes(container), []);
  } finally {
    globals.restore();
  }
});

test("first update after initial mount removes stale DOM attributes recorded on mount", () => {
  const { globals, container, root } = setup();
  try {
    function StepButton({ step }: { step: 1 | 2 }): JSX.Element {
      return step === 1 ? (
        <button
          type="button"
          role="radio"
          aria-checked="true"
          data-active="true"
          disabled={true}
          className="step-one-radio"
        >
          Storage choice
        </button>
      ) : (
        <button type="button" data-action="submit">
          Set up &amp; draft starter docs
        </button>
      );
    }

    root.render(<StepButton step={1} />);
    const btn = container.querySelector("button") as FakeElement;
    assert.equal(btn.getAttribute("role"), "radio");
    assert.equal(btn.getAttribute("aria-checked"), "true");
    assert.equal(btn.getAttribute("data-active"), "true");
    assert.equal(btn.getAttribute("disabled"), "");
    assert.equal(btn.getAttribute("class"), "step-one-radio");

    // Very first update after initial mount must strip every prop omitted from next render.
    root.render(<StepButton step={2} />);
    assert.equal(btn.getAttribute("role"), null);
    assert.equal(btn.getAttribute("aria-checked"), null);
    assert.equal(btn.getAttribute("data-active"), null);
    assert.equal(btn.getAttribute("disabled"), null);
    assert.equal(btn.getAttribute("class"), null);
    assert.equal(btn.getAttribute("data-action"), "submit");
  } finally {
    globals.restore();
  }
});

test("toggling a conditional unkeyed sibling preserves following component state and DOM identity without remounting", () => {
  const { globals, container, root } = setup();
  try {
    let listMounts = 0;

    function StatefulList(): JSX.Element {
      const [expanded, setExpanded] = useState(false);
      useEffect(() => {
        listMounts += 1;
      }, []);
      return (
        <ul data-list="true" data-expanded={expanded ? "true" : "false"}>
          <li>
            <button type="button" data-toggle="true" onClick={() => setExpanded((prev) => !prev)}>
              toggle
            </button>
          </li>
        </ul>
      );
    }

    function View({ showBanner }: { readonly showBanner: boolean }): JSX.Element {
      return (
        <section>
          <header>Inbox</header>
          {showBanner ? <div data-banner="true">Banner</div> : null}
          <StatefulList />
          <footer data-footer="true">Footer</footer>
        </section>
      );
    }

    root.render(<View showBanner={false} />);
    const ulBefore = container.querySelector('[data-list="true"]') as FakeElement;
    const footerBefore = container.querySelector('[data-footer="true"]') as FakeElement;
    assert.ok(ulBefore);
    assert.ok(footerBefore);
    assert.equal(listMounts, 1);

    // Flip internal state inside StatefulList before toggling the preceding conditional sibling.
    click(container.querySelector('[data-toggle="true"]') as FakeElement);
    flushPendingWork();
    assert.equal(ulBefore.getAttribute("data-expanded"), "true");

    // Showing the conditional sibling must reuse StatefulList + footer in place (zero remount).
    root.render(<View showBanner={true} />);
    assert.ok(container.querySelector('[data-banner="true"]'));
    assert.equal(container.querySelector('[data-list="true"]'), ulBefore);
    assert.equal(container.querySelector('[data-footer="true"]'), footerBefore);
    assert.equal(ulBefore.getAttribute("data-expanded"), "true");
    assert.equal(listMounts, 1);

    // Hiding it again must also preserve StatefulList + footer in place.
    root.render(<View showBanner={false} />);
    assert.equal(container.querySelector('[data-banner="true"]'), null);
    assert.equal(container.querySelector('[data-list="true"]'), ulBefore);
    assert.equal(container.querySelector('[data-footer="true"]'), footerBefore);
    assert.equal(ulBefore.getAttribute("data-expanded"), "true");
    assert.equal(listMounts, 1);
  } finally {
    globals.restore();
  }
});

test("SVG elements inside nested arrays keep SVG namespace", () => {
  const { globals, container, root } = setup();
  try {
    const paths = ["M0 0 L10 10", "M10 0 L0 10"];
    function Icon(): JSX.Element {
      return (
        <svg viewBox="0 0 12 12">
          {null}
          {paths.map((d, idx) => (
            <path key={String(idx)} d={d} />
          ))}
        </svg>
      );
    }
    root.render(<Icon />);
    const svg = container.querySelector("svg") as FakeElement;
    const pathNodes = svg.querySelectorAll("path");
    assert.equal(pathNodes.length, 2);
    for (const p of pathNodes) {
      assert.equal(p.namespaceURI, "http://www.w3.org/2000/svg");
    }
  } finally {
    globals.restore();
  }
});





