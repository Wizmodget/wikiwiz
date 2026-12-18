/**
 * Browser Face Entrypoint (`"./client" -> "./dist/client.js"`, Lazy-CJS) for `wikiwiz-dsh-plugin` (`D013`, `WOS-89`).
 *
 * Thin DeepSeek Harness Cordis browser registration shell delegating `WikiWebShell`,
 * `WikiWizErrorBoundary`, views, design-system, styles, and locales to `@wikiwiz/ui`.
 *
 * Enforces all DSH browser guardrails:
 * 1. Zero outer-scope side effects: `<style>` injection and locale dictionary registration run
 *    inside `apply(ctx)` wrapped in `ctx.effect(...)` disposers (`dsh-client-hmr` safe).
 * 2. Registers `main` (`key: "wikiwiz"`) strictly BEFORE `sidebar.panellist` (`id: "wikiwiz"`, `order: 20`)
 *    so `ctx.layout.selectPanel("wikiwiz")` never throws synchronously (`landmine-dsh-sidebar-main-slot-and-chrome-clearance`).
 * 3. Resets active panel to `null` if the plugin fiber is unloaded while `"wikiwiz"` is active.
 */

import { type JSX, useState } from "react";
import { jsx } from "react/jsx-runtime";
import { AtlasView } from "@wikiwiz/ui/views/atlas";
import { InboxView } from "@wikiwiz/ui/views/inbox";
import { LineageView } from "@wikiwiz/ui/views/lineage";
import type {
  DshClientContext,
  DshDisposer,
  DshMainPanelSlotProps,
} from "../contracts/dsh-sdk.js";
import {
  WIKIWIZ_LOCALE_NS,
  WIKIWIZ_PANEL_ID,
  WIKIWIZ_SIDEBAR_ORDER,
} from "../contracts/dsh-sdk.js";
import {
  WikiWebShell,
  WikiWizErrorBoundary,
  WikiWizSidebarIcon,
  createWikiWizRpcClient,
  enMessages,
  mountWikiWebStyles,
  registerWikiwizSearchShortcut,
  resetPersistedSpineTargetToHome,
  zhMessages,
} from "./shell/index.js";

export const PANEL_ID = WIKIWIZ_PANEL_ID;
export const LOCALE_NS = WIKIWIZ_LOCALE_NS;

export const inject = [
  "connection",
  "locale",
  "layout",
  "slots",
] as const;

export function apply(ctx: DshClientContext): DshDisposer {
  const disposers: DshDisposer[] = [];

  disposers.push(
    ctx.effect(() => mountWikiWebStyles(), "wikiwiz: shell-styles"),
  );

  disposers.push(
    ctx.effect(
      () =>
        ctx.locale.register(LOCALE_NS, {
          en: enMessages,
          zh: zhMessages,
        }),
      "wikiwiz: locale-dictionaries",
    ),
  );

  const t =
    typeof ctx.locale.bind === "function"
      ? ctx.locale.bind(LOCALE_NS)
      : (key: string, params?: Readonly<Record<string, string | number>>) =>
          ctx.locale.translate(LOCALE_NS, key, params);

  const rpcClient = createWikiWizRpcClient();

  const searchShortcutDisposer = registerWikiwizSearchShortcut(ctx, {
    label: () => t("openSearchCommandLabel"),
  });
  if (searchShortcutDisposer) {
    disposers.push(searchShortcutDisposer);
  }

  function WikiWebRoot(slotProps: DshMainPanelSlotProps): JSX.Element {
    const [recoveryNonce, setRecoveryNonce] = useState<number>(0);
    const isZh = (ctx.locale.getSnapshot?.().active ?? "en").toLowerCase().startsWith("zh");
    const messages = isZh ? zhMessages : enMessages;
    return jsx(WikiWizErrorBoundary, {
      boundaryId: "root",
      resetKey: String(recoveryNonce),
      title: messages.stageErrorTitle,
      description: messages.stageErrorDescription,
      returnHomeLabel: messages.stageErrorReturnHome,
      retryLabel: messages.stageErrorRetry,
      onReturnHome: () => {
        resetPersistedSpineTargetToHome();
        setRecoveryNonce((prev) => prev + 1);
      },
      children: jsx(
        WikiWebShell,
        {
          ...slotProps,
          rpcClient,
          layout: ctx.layout,
          localeService: ctx.locale,
        },
        `shell-${recoveryNonce}`,
      ),
    });
  }

  // CRITICAL ORDERING INVARIANT (`landmine-dsh-sidebar-main-slot-and-chrome-clearance`):
  // Register `main` (`key: "wikiwiz"`) BEFORE `sidebar.panellist` (`id: "wikiwiz"`).
  disposers.push(
    ctx.slots.inject("main", () =>
      ctx.slots.register(
        {
          name: "main",
          key: PANEL_ID,
          locale: LOCALE_NS,
        },
        WikiWebRoot,
      ),
    ),
  );

  disposers.push(
    ctx.slots.inject("sidebar.panellist", () =>
      ctx.slots.register(
        {
          name: "sidebar.panellist",
          id: PANEL_ID,
          order: WIKIWIZ_SIDEBAR_ORDER,
          locale: LOCALE_NS,
          label: () => t("sidebarLabel"),
        },
        WikiWizSidebarIcon,
      ),
    ),
  );

  disposers.push(
    ctx.effect(
      () => () => {
        if (ctx.layout.panelInfo?.getSnapshot().activePanelId === PANEL_ID) {
          ctx.layout.selectPanel(null);
        }
      },
      "wikiwiz: active-panel-unload-guard",
    ),
  );

  return () => {
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      disposers[i]?.();
    }
  };
}

export * from "../contracts/index.js";
export * from "./shell/index.js";
export { AtlasView, InboxView, LineageView };
