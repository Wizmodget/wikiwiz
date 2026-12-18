/**
 * Container-Driven Compact Viewport Measurement for the Shared Shell (`D013`, `WOS-88`).
 *
 * `@media` queries measure the **window**, not the element. Inside a Code-OSS Activity Bar sidebar
 * the shell can be `340px` wide on a `1440px` monitor, so every window-based breakpoint reports
 * "wide" while the panel clips horizontally. The shell therefore measures its **own container** and
 * flips a `data-ww-compact` attribute, letting the CSS adapt per instance instead of per viewport.
 *
 * Measurement precedence:
 * 1. `host.getViewportWidthPx()` — a harness that owns layout (DSH `ctx.layout`, Code-OSS
 *    `WebviewPanel.onDidChangeViewState`).
 * 2. `ResizeObserver` on the shell root element — no host cooperation needed.
 * 3. `globalThis.innerWidth` + a `resize` listener — plain browsers and MCP Apps frames.
 *
 * Every source is optional and feature-detected, so this module is safe under a fake DOM with no
 * `ResizeObserver`, no `window`, and no `navigator`.
 */

import { useEffect, useState } from "react";
import type { WikiWebShellHostAdapter } from "../contracts.js";
import { isCompactWikiWebViewport } from "../contracts.js";

interface ElementWithWidth {
  readonly clientWidth?: number;
  readonly offsetWidth?: number;
}

interface ResizeObserverLike {
  observe(target: unknown): void;
  disconnect(): void;
}

interface ResizeObserverCtor {
  new (callback: () => void): ResizeObserverLike;
}

export const WIKIWIZ_COMPACT_FLOW_LABEL_MAX_PX = 460 as const;

export function isNarrowFlowLabelViewport(widthPx: number | undefined | null): boolean {
  return (
    typeof widthPx === "number" &&
    Number.isFinite(widthPx) &&
    widthPx > 0 &&
    widthPx < WIKIWIZ_COMPACT_FLOW_LABEL_MAX_PX
  );
}

export interface WikiWebCompactViewport {
  /** `true` when the measured container (or window) width is `<= 720px` (`D013`). */
  readonly compact: boolean;
  /** `true` when the measured width is `< 460px` so `System flow` shortens to `Flow` (`D022`). */
  readonly narrowFlowLabel: boolean;
  /** Last measured width, or `undefined` when nothing could be measured (fake DOM/SSR). */
  readonly widthPx: number | undefined;
}

function readElementWidth(element: ElementWithWidth | null | undefined): number | undefined {
  if (!element) {
    return undefined;
  }
  const clientWidth = element.clientWidth;
  if (typeof clientWidth === "number" && Number.isFinite(clientWidth) && clientWidth > 0) {
    return clientWidth;
  }
  const offsetWidth = element.offsetWidth;
  if (typeof offsetWidth === "number" && Number.isFinite(offsetWidth) && offsetWidth > 0) {
    return offsetWidth;
  }
  return undefined;
}

function readWindowWidth(): number | undefined {
  const candidate = (globalThis as { innerWidth?: unknown }).innerWidth;
  return typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0
    ? candidate
    : undefined;
}

/**
 * Measures the shell container width and reports whether compact (`<= 720px`) mode applies.
 *
 * `ref` points at the shell root element; passing `null` falls back to the window.
 */
export function useWikiWebCompactViewport(
  host: WikiWebShellHostAdapter | undefined,
  ref: { current: unknown } | null,
): WikiWebCompactViewport {
  const read = (): number | undefined => {
    const fromHost = host?.getViewportWidthPx?.();
    if (typeof fromHost === "number" && Number.isFinite(fromHost) && fromHost > 0) {
      return fromHost;
    }
    const fromElement = readElementWidth(ref?.current as ElementWithWidth | null | undefined);
    if (fromElement !== undefined) {
      return fromElement;
    }
    return readWindowWidth();
  };

  const [widthPx, setWidthPx] = useState<number | undefined>(() => read());

  useEffect(() => {
    const remeasure = () => {
      const next = read();
      setWidthPx((prev) => (prev === next ? prev : next));
    };

    remeasure();

    const disposers: Array<() => void> = [];

    const subscribeLayout = host?.subscribeLayout;
    if (typeof subscribeLayout === "function") {
      disposers.push(subscribeLayout(remeasure));
    }

    const ResizeObserverImpl = (globalThis as { ResizeObserver?: ResizeObserverCtor })
      .ResizeObserver;
    const target = ref?.current;
    if (typeof ResizeObserverImpl === "function" && target) {
      const observer = new ResizeObserverImpl(remeasure);
      try {
        observer.observe(target);
        disposers.push(() => observer.disconnect());
      } catch {
        // Fake DOM targets may reject observation; the window listener below still covers browsers.
      }
    }

    const windowLike = globalThis as {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };
    if (typeof windowLike.addEventListener === "function") {
      windowLike.addEventListener("resize", remeasure);
      disposers.push(() => windowLike.removeEventListener?.("resize", remeasure));
    }

    return () => {
      for (const dispose of disposers) {
        dispose();
      }
    };
    // `read` closes over `host` and `ref`, both of which are stable for a mounted shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, ref]);

  return {
    compact: isCompactWikiWebViewport(widthPx),
    narrowFlowLabel: isNarrowFlowLabelViewport(widthPx),
    widthPx,
  };
}
