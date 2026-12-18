/**
 * DSH `ctx.shortcuts` Search Shortcut Registration (`P-WOS-29`, `WOS-40`, `D013`, `WOS-89`).
 *
 * Bridges DeepSeek Harness's optional `ctx.shortcuts` command registry (`wikiwiz.openSearch` with
 * `WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS`, deliberately omitting `web:linux`) onto `@wikiwiz/ui/shell`'s
 * shared search-open listener set (`subscribeSearchOpenRequest` / `requestOpenSearch`), so pressing
 * `Mod+Shift+K` in DSH opens the mounted `@wikiwiz/ui` `WikiWebShell` palette directly.
 */

import {
  isEditableShortcutTarget,
  requestOpenSearch,
  searchOpenListenerCount,
  subscribeSearchOpenRequest,
} from "@wikiwiz/ui/shell";
import type { WikiWizSearchOpenListener } from "@wikiwiz/ui/shell";
import type {
  DshClientContext,
  DshDisposer,
  DshShortcutCommand,
  DshShortcutContext,
  DshShortcutResolution,
} from "../../contracts/dsh-sdk.js";
import {
  WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID,
  WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS,
} from "../../contracts/dsh-sdk.js";

export {
  isEditableShortcutTarget,
  requestOpenSearch,
  searchOpenListenerCount,
  subscribeSearchOpenRequest,
};
export type { WikiWizSearchOpenListener };

export interface WikiWizSearchShortcutOptions {
  /** Localized palette label (`dsh-client-shortcuts` menu narration). */
  readonly label?: () => string;
}

/**
 * Declares the `wikiwiz.openSearch` command for `ctx.shortcuts.register(...)`.
 */
export function createWikiwizSearchShortcutCommand(
  options: WikiWizSearchShortcutOptions = {},
): DshShortcutCommand {
  const label = options.label ?? (() => "Open WikiWiz search");
  return {
    id: WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID,
    label,
    aliases: ["search", "wikiwiz-search", "wikiwiz search"],
    defaults: WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS,
    regions: ["page"],
    modals: [],
    resolve(context: DshShortcutContext): DshShortcutResolution {
      if (context.region !== "page") {
        return { status: "blocked", reason: "wikiwiz-search-region" };
      }
      if (context.modal !== null) {
        return { status: "blocked", reason: "wikiwiz-search-modal" };
      }
      if (searchOpenListenerCount() === 0) {
        return { status: "pass" };
      }
      return {
        status: "handled",
        run() {
          requestOpenSearch();
        },
      };
    },
  };
}

/**
 * Registers the search shortcut when the optional `ctx.shortcuts` service is present.
 */
export function registerWikiwizSearchShortcut(
  ctx: Pick<DshClientContext, "shortcuts" | "effect" | "inject">,
  options: WikiWizSearchShortcutOptions = {},
): DshDisposer | null {
  const command = createWikiwizSearchShortcutCommand(options);
  if (typeof ctx.inject === "function") {
    return ctx.inject(["shortcuts"], (shortcutsCtx) => {
      if (!shortcutsCtx.shortcuts) {
        return () => {};
      }
      return shortcutsCtx.effect(
        () => shortcutsCtx.shortcuts!.register(command),
        "wikiwiz: search-shortcut",
      );
    });
  }
  const shortcuts = ctx.shortcuts;
  if (!shortcuts) {
    return null;
  }
  return ctx.effect(() => shortcuts.register(command), "wikiwiz: search-shortcut");
}
