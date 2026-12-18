/**
 * Minimal Fake DOM for Offline Reconciler Tests (`D013`, `WOS-88`).
 *
 * `@wikiwiz/ui` has zero npm runtime dependencies, which rules out `jsdom`. This harness implements
 * exactly the DOM surface the standalone reconciler and the `*_STYLES` mount functions touch:
 * element/text creation (HTML + SVG namespaced), attribute and `dataset` handling, mutable `style`
 * with `setProperty`/`removeProperty`, child ordering primitives (`appendChild`, `insertBefore`,
 * `removeChild`, `firstChild`, `nextSibling`), bubbling event dispatch, and a tiny attribute
 * `querySelector`.
 *
 * Anything the reconciler needs that is missing here is a bug in the reconciler's DOM surface, not a
 * harness gap — keep the two in sync deliberately.
 */

export class FakeStyle {
  private readonly values = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.values.set(name, value);
    Object.defineProperty(this, name, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }

  removeProperty(name: string): void {
    this.values.delete(name);
    delete (this as unknown as Record<string, unknown>)[name];
  }

  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }

  toJSON(): Record<string, string> {
    return Object.fromEntries(this.values);
  }
}

interface FakeListener {
  readonly type: string;
  readonly listener: (event: FakeEvent) => void;
}

export class FakeEvent {
  type: string;
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;
  cancelBubble = false;
  defaultPrevented = false;
  readonly bubbles: boolean;
  readonly cancelable = true;
  readonly #detail: Record<string, unknown>;

  constructor(type: string, detail: Record<string, unknown> = {}, bubbles = true) {
    this.type = type;
    this.#detail = detail;
    this.bubbles = bubbles;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.cancelBubble = true;
  }

  get key(): string | undefined {
    return this.#detail.key as string | undefined;
  }

  get metaKey(): boolean {
    return this.#detail.metaKey === true;
  }

  get ctrlKey(): boolean {
    return this.#detail.ctrlKey === true;
  }

  get shiftKey(): boolean {
    return this.#detail.shiftKey === true;
  }

  get altKey(): boolean {
    return this.#detail.altKey === true;
  }

  get button(): number {
    return (this.#detail.button as number | undefined) ?? 0;
  }

  get clientX(): number {
    return (this.#detail.clientX as number | undefined) ?? 0;
  }

  get clientY(): number {
    return (this.#detail.clientY as number | undefined) ?? 0;
  }
}

class FakeNodeBase {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): FakeNode | null {
    const parent = this.parentNode;
    if (!parent) {
      return null;
    }
    const index = parent.childNodes.indexOf(this as unknown as FakeNode);
    return index >= 0 ? (parent.childNodes[index + 1] ?? null) : null;
  }

  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this as unknown as FakeNode;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends FakeNode>(child: T, reference: FakeNode | null): T {
    if (reference === null || reference === undefined) {
      return this.appendChild(child);
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const index = this.childNodes.indexOf(reference);
    if (index < 0) {
      return this.appendChild(child);
    }
    child.parentNode = this as unknown as FakeNode;
    this.childNodes.splice(index, 0, child);
    return child;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) {
      this.childNodes.splice(index, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this as unknown as FakeNode);
  }
}

export class FakeText extends FakeNodeBase {
  readonly nodeType = 3;
  nodeValue: string;

  constructor(text: string) {
    super();
    this.nodeValue = text;
  }

  get textContent(): string {
    return this.nodeValue;
  }

  set textContent(value: string) {
    this.nodeValue = value;
  }
}

type FakeNode = FakeElement | FakeText;

export class FakeElement extends FakeNodeBase {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly namespaceURI: string | null;
  readonly attributes = new Map<string, string>();
  readonly style = new FakeStyle();
  readonly listenerMap: FakeListener[] = [];
  value: unknown = "";
  checked = false;
  clientWidth = 0;
  offsetWidth = 0;
  private readonly datasetValues = new Map<string, string>();

  constructor(tagName: string, namespaceURI: string | null = null) {
    super();
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = namespaceURI;
  }

  private get datasetTarget(): Record<string, string> {
    const target = Object.create(null) as Record<string, string>;
    for (const [key, value] of this.datasetValues) {
      Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return target;
  }

  get dataset(): Record<string, string> {
    const self = this;
    return new Proxy(this.datasetTarget, {
      get(_target, property) {
        return typeof property === "string" ? (self.datasetValues.get(property) ?? undefined) : undefined;
      },
      set(_target, property, value) {
        if (typeof property !== "string") {
          return false;
        }
        self.datasetValues.set(property, String(value));
        self.attributes.set(`data-${toKebab(property)}`, String(value));
        return true;
      },
      has(_target, property) {
        return typeof property === "string" && self.datasetValues.has(property);
      },
    });
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith("data-")) {
      this.datasetValues.set(toCamel(name.slice(5)), value);
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) as string) : null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name.startsWith("data-")) {
      this.datasetValues.delete(toCamel(name.slice(5)));
    }
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.childNodes = [];
    if (value.length > 0) {
      const text = new FakeText(value);
      text.parentNode = this;
      this.childNodes.push(text);
    }
  }

  addEventListener(type: string, listener: (event: FakeEvent) => void): void {
    this.listenerMap.push({ type, listener });
  }

  removeEventListener(type: string, listener: (event: FakeEvent) => void): void {
    const index = this.listenerMap.findIndex(
      (entry) => entry.type === type && entry.listener === listener,
    );
    if (index >= 0) {
      this.listenerMap.splice(index, 1);
    }
  }

  /**
   * Bubbling dispatch that mirrors `Element.dispatchEvent` closely enough for delegated handlers:
   * invokes listeners on the target then each ancestor, stopping when a listener calls
   * `stopPropagation()`.
   */
  dispatchEvent(event: FakeEvent): boolean {
    event.target = this;
    let cursor: FakeNode | null = this;
    while (cursor) {
      if (cursor instanceof FakeElement) {
        event.currentTarget = cursor;
        for (const entry of [...cursor.listenerMap]) {
          if (entry.type === event.type) {
            entry.listener(event);
          }
        }
      }
      if (event.cancelBubble || !event.bubbles) {
        break;
      }
      cursor = cursor.parentNode;
    }
    return !event.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(new FakeEvent("click"));
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matcher = parseSimpleSelector(selector);
    const found: FakeElement[] = [];
    const walk = (node: FakeNode): void => {
      if (node instanceof FakeElement && matcher(node)) {
        found.push(node);
      }
      for (const child of node.childNodes) {
        walk(child);
      }
    };
    for (const child of this.childNodes) {
      walk(child);
    }
    return found;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((child): child is FakeElement => child instanceof FakeElement);
  }

  getBoundingClientRect(): { width: number; height: number; top: number; left: number } {
    return { width: this.clientWidth, height: 0, top: 0, left: 0 };
  }
}

export class FakeDocument {
  readonly nodeType = 9;
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;

  constructor() {
    this.documentElement = new FakeElement("html");
    this.head = new FakeElement("head");
    this.body = new FakeElement("body");
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, "http://www.w3.org/1999/xhtml");
  }

  createElementNS(namespaceURI: string, tagName: string): FakeElement {
    return new FakeElement(tagName, namespaceURI);
  }

  createTextNode(text: string): FakeText {
    return new FakeText(text);
  }

  getElementById(id: string): FakeElement | null {
    return this.body.querySelector(`[id="${id}"]`) ?? this.documentElement.querySelector(`[id="${id}"]`);
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  get defaultView(): unknown {
    return undefined;
  }
}

function toKebab(value: string): string {
  return value.replace(/[A-Z]/gu, (match) => `-${match.toLowerCase()}`);
}

function toCamel(value: string): string {
  return value.replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
}

/**
 * Parses the two selector shapes the style mounts use: `tag` and `tag[attr=value]`
 * (`[attr="value"]` also accepted, as emitted by `JSON.stringify`).
 */
function parseSimpleSelector(selector: string): (element: FakeElement) => boolean {
  const trimmed = selector.trim();
  const attributeMatch = /^([a-zA-Z0-9-]+)?\[([a-zA-Z0-9-]+)\s*=\s*"?([^"\]]*)"?\]$/u.exec(trimmed);
  if (attributeMatch) {
    const tag = attributeMatch[1];
    const attributeName = attributeMatch[2] as string;
    const attributeValue = attributeMatch[3] as string;
    return (element) =>
      (tag === undefined || element.tagName === tag.toUpperCase()) &&
      element.getAttribute(attributeName) === attributeValue;
  }
  return (element) => element.tagName === trimmed.toUpperCase() || trimmed === "*";
}

/**
 * Installs a fresh fake `document`/`navigator`/`innerWidth` onto `globalThis` and returns the
 * document plus a disposer that restores the previous descriptors.
 *
 * Node 24 exposes `globalThis.navigator` as a getter-only accessor, so globals are swapped through
 * `Object.defineProperty` rather than plain assignment.
 */
export function installFakeGlobals(options: {
  readonly width?: number;
  readonly language?: string;
} = {}): { document: FakeDocument; restore(): void } {
  const document = new FakeDocument();
  const names = ["document", "navigator", "innerWidth", "ResizeObserver"] as const;
  const previousDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const name of names) {
    previousDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }

  const define = (name: string, value: unknown): void => {
    Object.defineProperty(globalThis, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  };

  define("document", document);
  define("navigator", { language: options.language ?? "en-US" });
  define("innerWidth", options.width ?? 1440);
  // Deliberately absent: the reconciler must work when ResizeObserver does not exist.
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;

  return {
    document,
    restore() {
      for (const name of names) {
        const descriptor = previousDescriptors.get(name);
        if (descriptor === undefined) {
          delete (globalThis as unknown as Record<string, unknown>)[name];
        } else {
          Object.defineProperty(globalThis, name, descriptor);
        }
      }
    },
  };
}

/** Cast helper: the fake DOM is structurally compatible with the surface the reconciler uses. */
export function asDocument(document: FakeDocument): Document {
  return document as unknown as Document;
}

export function asNode(element: FakeElement | FakeText): Node {
  return element as unknown as Node;
}
