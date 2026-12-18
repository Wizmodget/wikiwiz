/**
 * Offline Ambient Module & Global Declarations for `wikiwiz-dsh-plugin`.
 *
 * Mirrors the runtime `PLATFORM_MODULES` table provided by DeepSeek Harness `0.2.2-rc.1`
 * so `tsc -b` compiles and typechecks `.ts` and `.tsx` modules 100% offline inside
 * `./Scripts/verify.sh` without requiring external `@types/react` or `/Applications/DeepSeek Harness.app`.
 */

declare module "react" {
  export type Key = string | number;

  export interface ReactElement<P = any, T = any> {
    readonly $$typeof: symbol;
    readonly type: T;
    readonly props: P;
    readonly key: string | null;
  }

  export type ReactNode =
    | ReactElement
    | string
    | number
    | boolean
    | null
    | undefined
    | Iterable<ReactNode>
    | readonly ReactNode[];

  export interface RefObject<T> {
    current: T;
  }

  export type RefCallback<T> = (instance: T | null) => void;
  export type Ref<T> = RefObject<T> | RefCallback<T> | null | undefined;

  export interface CSSProperties {
    [property: string]: string | number | undefined;
  }

  export interface SyntheticEvent<T = Element> {
    readonly currentTarget: T;
    readonly target: EventTarget & T;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly defaultPrevented: boolean;
    preventDefault(): void;
    stopPropagation(): void;
  }

  export interface MouseEvent<T = Element> extends SyntheticEvent<T> {
    readonly button: number;
    readonly clientX: number;
    readonly clientY: number;
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
  }

  export interface KeyboardEvent<T = Element> extends SyntheticEvent<T> {
    readonly key: string;
    readonly code: string;
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
    readonly repeat: boolean;
  }

  export interface ChangeEvent<T = Element> extends SyntheticEvent<T> {
    readonly target: EventTarget & T;
  }

  export interface FormEvent<T = Element> extends SyntheticEvent<T> {}
  export interface FocusEvent<T = Element> extends SyntheticEvent<T> {}

  export type EventHandler<E extends SyntheticEvent<any>> = (event: E) => void;
  export type MouseEventHandler<T = Element> = EventHandler<MouseEvent<T>>;
  export type KeyboardEventHandler<T = Element> = EventHandler<KeyboardEvent<T>>;
  export type ChangeEventHandler<T = Element> = EventHandler<ChangeEvent<T>>;
  export type FormEventHandler<T = Element> = EventHandler<FormEvent<T>>;
  export type FocusEventHandler<T = Element> = EventHandler<FocusEvent<T>>;

  export interface HTMLAttributes<T = HTMLElement> {
    key?: Key | null;
    ref?: Ref<T>;
    children?: ReactNode;
    id?: string;
    className?: string;
    style?: CSSProperties;
    title?: string;
    role?: string;
    tabIndex?: number;
    hidden?: boolean;
    dir?: "ltr" | "rtl" | "auto";
    lang?: string;
    draggable?: boolean;
    onClick?: MouseEventHandler<T>;
    onDoubleClick?: MouseEventHandler<T>;
    onMouseDown?: MouseEventHandler<T>;
    onMouseUp?: MouseEventHandler<T>;
    onMouseEnter?: MouseEventHandler<T>;
    onMouseLeave?: MouseEventHandler<T>;
    onKeyDown?: KeyboardEventHandler<T>;
    onKeyUp?: KeyboardEventHandler<T>;
    onFocus?: FocusEventHandler<T>;
    onBlur?: FocusEventHandler<T>;
    onChange?: ChangeEventHandler<T>;
    onInput?: FormEventHandler<T>;
    onSubmit?: FormEventHandler<T>;
    [dataOrAriaAttribute: `data-${string}`]: string | number | boolean | undefined;
    [ariaAttribute: `aria-${string}`]: string | number | boolean | undefined;
  }

  export interface ButtonHTMLAttributes<T = HTMLButtonElement> extends HTMLAttributes<T> {
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
    name?: string;
    value?: string | number;
    form?: string;
  }

  export interface InputHTMLAttributes<T = HTMLInputElement> extends HTMLAttributes<T> {
    type?: string;
    value?: string | number | readonly string[];
    defaultValue?: string | number;
    checked?: boolean;
    defaultChecked?: boolean;
    placeholder?: string;
    disabled?: boolean;
    readOnly?: boolean;
    required?: boolean;
    min?: number | string;
    max?: number | string;
    step?: number | string;
    name?: string;
    autoComplete?: string;
    autoFocus?: boolean;
    spellCheck?: boolean;
  }

  export interface TextareaHTMLAttributes<T = HTMLTextAreaElement> extends HTMLAttributes<T> {
    value?: string;
    defaultValue?: string;
    placeholder?: string;
    rows?: number;
    cols?: number;
    disabled?: boolean;
    readOnly?: boolean;
    required?: boolean;
    name?: string;
    autoFocus?: boolean;
    spellCheck?: boolean;
  }

  export interface SelectHTMLAttributes<T = HTMLSelectElement> extends HTMLAttributes<T> {
    value?: string | number;
    defaultValue?: string | number;
    disabled?: boolean;
    multiple?: boolean;
    required?: boolean;
    name?: string;
  }

  export interface OptionHTMLAttributes<T = HTMLOptionElement> extends HTMLAttributes<T> {
    value?: string | number;
    disabled?: boolean;
    selected?: boolean;
    label?: string;
  }

  export interface LabelHTMLAttributes<T = HTMLLabelElement> extends HTMLAttributes<T> {
    htmlFor?: string;
  }

  export interface AnchorHTMLAttributes<T = HTMLAnchorElement> extends HTMLAttributes<T> {
    href?: string;
    target?: string;
    rel?: string;
    download?: string | boolean;
  }

  export interface DetailsHTMLAttributes<T = HTMLDetailsElement> extends HTMLAttributes<T> {
    open?: boolean;
    onToggle?: SyntheticEvent<T> extends infer E ? (event: E) => void : never;
  }

  export interface DialogHTMLAttributes<T = HTMLDialogElement> extends HTMLAttributes<T> {
    open?: boolean;
  }

  export interface TableCellHTMLAttributes<T = HTMLTableCellElement> extends HTMLAttributes<T> {
    colSpan?: number;
    rowSpan?: number;
    scope?: string;
  }

  export interface SVGAttributes<T = SVGElement> {
    key?: Key | null;
    ref?: Ref<T>;
    children?: ReactNode;
    id?: string;
    className?: string;
    style?: CSSProperties;
    role?: string;
    tabIndex?: number;
    xmlns?: string;
    viewBox?: string;
    width?: number | string;
    height?: number | string;
    fill?: string;
    fillOpacity?: number | string;
    fillRule?: "nonzero" | "evenodd" | "inherit";
    stroke?: string;
    strokeWidth?: number | string;
    strokeOpacity?: number | string;
    strokeLinecap?: "butt" | "round" | "square" | "inherit";
    strokeLinejoin?: "miter" | "round" | "bevel" | "inherit";
    strokeDasharray?: number | string;
    d?: string;
    cx?: number | string;
    cy?: number | string;
    r?: number | string;
    rx?: number | string;
    ry?: number | string;
    x?: number | string;
    y?: number | string;
    x1?: number | string;
    y1?: number | string;
    x2?: number | string;
    y2?: number | string;
    points?: string;
    transform?: string;
    textAnchor?: "start" | "middle" | "end" | "inherit";
    dominantBaseline?: string;
    fontSize?: number | string;
    fontWeight?: number | string;
    fontFamily?: string;
    opacity?: number | string;
    markerEnd?: string;
    markerStart?: string;
    markerWidth?: number | string;
    markerHeight?: number | string;
    refX?: number | string;
    refY?: number | string;
    orient?: string;
    onClick?: MouseEventHandler<T>;
    [dataOrAriaAttribute: `data-${string}`]: string | number | boolean | undefined;
    [ariaAttribute: `aria-${string}`]: string | number | boolean | undefined;
  }

  export type FC<P = {}> = (props: P) => ReactNode;
  export interface ComponentClass<P = {}, S = any> {
    new (props: P): Component<P, S>;
    getDerivedStateFromProps?(nextProps: Readonly<P>, prevState: S): Partial<S> | null;
    getDerivedStateFromError?(error: unknown): Partial<S> | null;
  }
  export type ComponentType<P = {}> = FC<P> | ComponentClass<P>;

  export interface ErrorInfo {
    readonly componentStack?: string | null;
  }

  export class Component<P = {}, S = {}> {
    static readonly isReactComponent?: Record<string, unknown>;
    readonly props: Readonly<P> & { readonly children?: ReactNode };
    state: Readonly<S>;
    constructor(props: P);
    setState<K extends keyof S>(
      state:
        | ((prevState: Readonly<S>, props: Readonly<P>) => Pick<S, K> | S | null)
        | (Pick<S, K> | S | null),
      callback?: () => void,
    ): void;
    render(): ReactNode;
    componentDidCatch?(error: Error, errorInfo: ErrorInfo): void;
  }

  export type SetStateAction<S> = S | ((prevState: S) => S);
  export type Dispatch<A> = (value: A) => void;
  export type EffectCallback = () => void | (() => void);
  export type DependencyList = readonly unknown[];

  export interface Context<T> {
    readonly Provider: FC<{ value: T; children?: ReactNode }>;
    readonly defaultValue?: T;
  }

  export const Fragment: FC<{ children?: ReactNode }>;

  export function createElement(
    type: any,
    props?: Record<string, unknown> | null,
    ...children: ReactNode[]
  ): ReactElement;
  export function cloneElement<P>(
    element: ReactElement<P>,
    props?: Partial<P> & Record<string, unknown>,
    ...children: ReactNode[]
  ): ReactElement<P>;
  export function isValidElement(object: unknown): object is ReactElement;

  export function useState<S>(initialState: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
  export function useState<S = undefined>(): [S | undefined, Dispatch<SetStateAction<S | undefined>>];
  export function useReducer<S, A>(
    reducer: (prevState: S, action: A) => S,
    initialState: S,
  ): [S, Dispatch<A>];
  export function useEffect(effect: EffectCallback, deps?: DependencyList): void;
  export function useLayoutEffect(effect: EffectCallback, deps?: DependencyList): void;
  export function useRef<T>(initialValue: T): RefObject<T>;
  export function useRef<T>(initialValue: T | null): RefObject<T | null>;
  export function useMemo<T>(factory: () => T, deps: DependencyList): T;
  export function useCallback<T extends (...args: any[]) => any>(callback: T, deps: DependencyList): T;
  export function useId(): string;
  export function useSyncExternalStore<Snapshot>(
    subscribe: (onStoreChange: () => void) => () => void,
    getSnapshot: () => Snapshot,
    getServerSnapshot?: () => Snapshot,
  ): Snapshot;
  export function createContext<T>(defaultValue: T): Context<T>;
  export function useContext<T>(context: Context<T>): T;
  export function memo<P>(component: FC<P>): FC<P>;
  export function forwardRef<T, P = {}>(
    render: (props: P, ref: Ref<T>) => ReactNode,
  ): FC<P & { ref?: Ref<T> }>;

  export const Children: {
    toArray(children: ReactNode): ReactNode[];
  };

  export namespace JSX {
    type Element = ReactElement;
    type ElementType = string | ComponentType<any>;
    interface ElementChildrenAttribute {
      children: {};
    }
    interface IntrinsicAttributes {
      key?: Key | null;
    }
    interface IntrinsicElements {
      a: AnchorHTMLAttributes<HTMLAnchorElement>;
      article: HTMLAttributes<HTMLElement>;
      aside: HTMLAttributes<HTMLElement>;
      b: HTMLAttributes<HTMLElement>;
      blockquote: HTMLAttributes<HTMLQuoteElement>;
      br: HTMLAttributes<HTMLBRElement>;
      button: ButtonHTMLAttributes<HTMLButtonElement>;
      code: HTMLAttributes<HTMLElement>;
      dd: HTMLAttributes<HTMLElement>;
      details: DetailsHTMLAttributes<HTMLDetailsElement>;
      dfn: HTMLAttributes<HTMLElement>;
      dialog: DialogHTMLAttributes<HTMLDialogElement>;
      div: HTMLAttributes<HTMLDivElement>;
      dl: HTMLAttributes<HTMLDListElement>;
      dt: HTMLAttributes<HTMLElement>;
      em: HTMLAttributes<HTMLElement>;
      fieldset: HTMLAttributes<HTMLFieldSetElement>;
      figcaption: HTMLAttributes<HTMLElement>;
      figure: HTMLAttributes<HTMLElement>;
      footer: HTMLAttributes<HTMLElement>;
      form: HTMLAttributes<HTMLFormElement>;
      h1: HTMLAttributes<HTMLHeadingElement>;
      h2: HTMLAttributes<HTMLHeadingElement>;
      h3: HTMLAttributes<HTMLHeadingElement>;
      h4: HTMLAttributes<HTMLHeadingElement>;
      h5: HTMLAttributes<HTMLHeadingElement>;
      h6: HTMLAttributes<HTMLHeadingElement>;
      header: HTMLAttributes<HTMLElement>;
      hr: HTMLAttributes<HTMLHRElement>;
      i: HTMLAttributes<HTMLElement>;
      input: InputHTMLAttributes<HTMLInputElement>;
      kbd: HTMLAttributes<HTMLElement>;
      label: LabelHTMLAttributes<HTMLLabelElement>;
      legend: HTMLAttributes<HTMLLegendElement>;
      li: HTMLAttributes<HTMLLIElement>;
      main: HTMLAttributes<HTMLElement>;
      mark: HTMLAttributes<HTMLElement>;
      nav: HTMLAttributes<HTMLElement>;
      ol: HTMLAttributes<HTMLOListElement>;
      optgroup: OptionHTMLAttributes<HTMLOptGroupElement>;
      option: OptionHTMLAttributes<HTMLOptionElement>;
      output: HTMLAttributes<HTMLOutputElement>;
      p: HTMLAttributes<HTMLParagraphElement>;
      pre: HTMLAttributes<HTMLPreElement>;
      progress: InputHTMLAttributes<HTMLProgressElement>;
      s: HTMLAttributes<HTMLElement>;
      section: HTMLAttributes<HTMLElement>;
      select: SelectHTMLAttributes<HTMLSelectElement>;
      small: HTMLAttributes<HTMLElement>;
      span: HTMLAttributes<HTMLSpanElement>;
      strong: HTMLAttributes<HTMLElement>;
      sub: HTMLAttributes<HTMLElement>;
      summary: HTMLAttributes<HTMLElement>;
      sup: HTMLAttributes<HTMLElement>;
      table: HTMLAttributes<HTMLTableElement>;
      tbody: HTMLAttributes<HTMLTableSectionElement>;
      td: TableCellHTMLAttributes<HTMLTableCellElement>;
      textarea: TextareaHTMLAttributes<HTMLTextAreaElement>;
      tfoot: HTMLAttributes<HTMLTableSectionElement>;
      th: TableCellHTMLAttributes<HTMLTableCellElement>;
      thead: HTMLAttributes<HTMLTableSectionElement>;
      time: HTMLAttributes<HTMLTimeElement>;
      tr: HTMLAttributes<HTMLTableRowElement>;
      ul: HTMLAttributes<HTMLUListElement>;
      svg: SVGAttributes<SVGSVGElement>;
      path: SVGAttributes<SVGPathElement>;
      circle: SVGAttributes<SVGCircleElement>;
      ellipse: SVGAttributes<SVGEllipseElement>;
      line: SVGAttributes<SVGLineElement>;
      polyline: SVGAttributes<SVGPolylineElement>;
      polygon: SVGAttributes<SVGPolygonElement>;
      rect: SVGAttributes<SVGRectElement>;
      g: SVGAttributes<SVGGElement>;
      defs: SVGAttributes<SVGDefsElement>;
      marker: SVGAttributes<SVGMarkerElement>;
      text: SVGAttributes<SVGTextElement>;
      tspan: SVGAttributes<SVGTSpanElement>;
      title: SVGAttributes<SVGTitleElement>;
    }
  }

  const ReactDefault: {
    readonly Fragment: typeof Fragment;
    readonly Children: typeof Children;
    readonly createElement: typeof createElement;
    readonly cloneElement: typeof cloneElement;
    readonly isValidElement: typeof isValidElement;
    readonly useState: typeof useState;
    readonly useReducer: typeof useReducer;
    readonly useEffect: typeof useEffect;
    readonly useLayoutEffect: typeof useLayoutEffect;
    readonly useRef: typeof useRef;
    readonly useMemo: typeof useMemo;
    readonly useCallback: typeof useCallback;
    readonly useId: typeof useId;
    readonly useSyncExternalStore: typeof useSyncExternalStore;
    readonly createContext: typeof createContext;
    readonly useContext: typeof useContext;
    readonly memo: typeof memo;
    readonly forwardRef: typeof forwardRef;
  };
  export default ReactDefault;
}

declare module "react/jsx-runtime" {
  import type { FC, Key, JSX as ReactJSX, ReactElement, ReactNode } from "react";
  export const Fragment: FC<{ children?: ReactNode }>;
  export function jsx(type: any, props: Record<string, unknown>, key?: Key): ReactElement;
  export function jsxs(type: any, props: Record<string, unknown>, key?: Key): ReactElement;
  export namespace JSX {
    type Element = ReactJSX.Element;
    type ElementType = ReactJSX.ElementType;
    interface ElementChildrenAttribute extends ReactJSX.ElementChildrenAttribute {}
    interface IntrinsicAttributes extends ReactJSX.IntrinsicAttributes {}
    interface IntrinsicElements extends ReactJSX.IntrinsicElements {}
  }
}

declare module "react/jsx-dev-runtime" {
  import type { FC, Key, JSX as ReactJSX, ReactElement, ReactNode } from "react";
  export const Fragment: FC<{ children?: ReactNode }>;
  export function jsxDEV(type: any, props: Record<string, unknown>, key?: Key): ReactElement;
  export namespace JSX {
    type Element = ReactJSX.Element;
    type ElementType = ReactJSX.ElementType;
    interface ElementChildrenAttribute extends ReactJSX.ElementChildrenAttribute {}
    interface IntrinsicAttributes extends ReactJSX.IntrinsicAttributes {}
    interface IntrinsicElements extends ReactJSX.IntrinsicElements {}
  }
}

declare module "react-dom" {
  import type { ReactElement, ReactNode } from "react";
  export function flushSync<R>(fn: () => R): R;
  export function createPortal(children: ReactNode, container: Element | DocumentFragment, key?: string | null): ReactElement;
}

declare module "react-dom/client" {
  import type { ReactNode } from "react";
  export interface Root {
    render(children: ReactNode): void;
    unmount(): void;
  }
  export function createRoot(container: Element | DocumentFragment): Root;
}

declare module "@deepseek-ai/cordis" {
  export class Context {
    effect(setup: () => () => void, label?: string): () => void;
    inject(deps: readonly string[], callback: (ctx: any) => void | (() => void)): () => void;
    get<T = unknown>(name: string): T | undefined;
    provide(name: string, value: unknown): void;
  }
  export class Service {
    readonly ctx: Context;
    readonly name: string;
    constructor(ctx: Context, name: string);
  }
}

declare module "zod" {
  export interface ZodType<T = unknown> {
    parse(value: unknown): T;
    optional(): ZodType<T | undefined>;
    nullable(): ZodType<T | null>;
    default(def: T): ZodType<T>;
    describe(text: string): ZodType<T>;
  }
  export const z: {
    string(): ZodType<string>;
    number(): ZodType<number>;
    boolean(): ZodType<boolean>;
    unknown(): ZodType<unknown>;
    enum<const T extends readonly [string, ...string[]]>(values: T): ZodType<T[number]>;
    array<T>(item: ZodType<T>): ZodType<T[]>;
    object<T extends Record<string, ZodType<any>>>(shape: T): ZodType<Record<string, unknown>>;
    record<V>(value: ZodType<V>): ZodType<Record<string, V>>;
  };
  export default z;
}

interface DshModuleLoaderEntry {
  readonly id: string;
  factory(require: (specifier: string) => unknown): unknown;
}

interface DshModuleLoaderGlobal {
  load(entry: DshModuleLoaderEntry): void;
}

interface DshTransportBridgeGlobal {
  fetch?: typeof fetch;
}

interface Window {
  __ModuleLoader__?: DshModuleLoaderGlobal;
  __DSH_TRANSPORT__?: DshTransportBridgeGlobal;
}

declare var __DSH_TRANSPORT__: DshTransportBridgeGlobal | undefined;
