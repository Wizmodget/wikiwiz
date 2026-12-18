/**
 * Portable Keyboard & Open-Search Plumbing for the Shared Shell (`P-WOS-29`, `WOS-40`, `D013`).
 *
 * The mounted `WikiWebShell` owns two cooperating search entry points:
 *
 * 1. **In-shell `/` and `Mod+Shift+K`** — handled by the shell's own `keydown` handler, with `/`
 *    suppressed inside editable elements.
 * 2. **Host shortcut registry** — a harness (DSH `ctx.shortcuts`, a Code-OSS keybinding, an MCP Apps
 *    frame) asks the mounted shell to open its palette.
 *
 * Path 2 is decoupled from the mounted React tree by the tiny listener set below, so a host binding
 * registered *before* any shell mounts resolves `pass` (nothing listening) and `handled` once one is.
 * Host-specific command registration stays in the harness package (`wikiwiz-dsh-plugin`, `WOS-89`);
 * only this host-neutral bus lives here.
 */

import { isTextEntryTarget } from "../views/cmdk/model.js";

/** Callback invoked when a host shortcut asks the mounted shell to open its search palette. */
export type WikiWizSearchOpenListener = (initialQuery?: string) => void;

const searchOpenListeners = new Set<WikiWizSearchOpenListener>();

/** Registers a shell listener for external open-search requests; returns its disposer. */
export function subscribeSearchOpenRequest(
  listener: WikiWizSearchOpenListener,
): () => void {
  searchOpenListeners.add(listener);
  return () => {
    searchOpenListeners.delete(listener);
  };
}

/** How many mounted shells are currently listening for open-search requests. */
export function searchOpenListenerCount(): number {
  return searchOpenListeners.size;
}

/**
 * Asks every mounted shell to open its search palette.
 *
 * @returns `true` when at least one shell handled the request (the host should treat the keystroke
 * as handled), `false` otherwise so the keystroke can fall through to the host.
 */
export function requestOpenSearch(initialQuery?: string): boolean {
  if (searchOpenListeners.size === 0) {
    return false;
  }
  for (const listener of [...searchOpenListeners]) {
    listener(initialQuery);
  }
  return true;
}

/** True for targets that must receive `/` literally instead of opening the palette. */
export function isEditableShortcutTarget(target: unknown): boolean {
  if (isTextEntryTarget(target)) {
    return true;
  }
  if (!target || typeof target !== "object") {
    return false;
  }
  const element = target as { readonly closest?: unknown };
  if (typeof element.closest === "function") {
    try {
      const closest = element.closest as (selectors: string) => unknown;
      if (
        closest(
          "input,textarea,select,[contenteditable='true'],[contenteditable=''],[contenteditable='plaintext-only']",
        ) !== null
      ) {
        return true;
      }
    } catch {
      // Detached or non-DOM targets simply fall through to "not editable".
    }
  }
  return false;
}
