/**
 * Thin DSH Shell Barrel over `@wikiwiz/ui/shell` (`D013`, `WOS-89`).
 *
 * Delegates `WikiWebShell`, `WikiWizErrorBoundary`, locales, session persistence, and shell CSS to
 * `@wikiwiz/ui/shell`, while keeping DSH-specific chrome bindings (`WikiWizSidebarIcon`,
 * `search-shortcut`, `createWikiWizRpcClient`) and bridging optional DSH `localeService` / `layout`
 * props onto `@wikiwiz/ui`'s `WikiWebShellHostAdapter`.
 */

import { type JSX, useMemo } from "react";
import { jsx } from "react/jsx-runtime";
import type { WikiWebShellHostAdapter } from "@wikiwiz/ui/contracts";
import {
  WikiWebShell as PortableWikiWebShell,
  type WikiWebShellProps as PortableWikiWebShellProps,
} from "@wikiwiz/ui/shell";
import type {
  DshClientLayoutService,
  DshClientLocaleService,
  DshLocaleSnapshot,
} from "../../contracts/dsh-sdk.js";

export * from "@wikiwiz/ui/shell";
export * from "./rpc-client.js";
export {
  type WikiWizSearchShortcutOptions,
  createWikiwizSearchShortcutCommand,
  registerWikiwizSearchShortcut,
} from "./search-shortcut.js";
export * from "./WikiWizSidebarIcon.js";

export interface WikiWebShellProps extends Omit<PortableWikiWebShellProps, "useLocale"> {
  /** Optional DSH layout service (`ctx.layout`), accepted for DSH slot parity. */
  readonly layout?: Pick<DshClientLayoutService, "selectPanel"> & Partial<DshClientLayoutService>;
  /** Optional DSH locale service (`ctx.locale`), mapped onto `host.locale` + `host.subscribeLocale`. */
  readonly localeService?: Partial<DshClientLocaleService>;
  /** Optional DSH `main` slot `useLocale` selector hook (`DshLocaleSnapshot` superset). */
  readonly useLocale?: <T>(selector: (snapshot: DshLocaleSnapshot) => T) => T;
}

export function WikiWebShell(props: WikiWebShellProps): JSX.Element {
  const { layout: _layout, localeService, host, useLocale, ...rest } = props;
  const rpcClient = rest.rpcClient;
  const mergedHost = useMemo<WikiWebShellHostAdapter | undefined>(() => {
    const rpcCopyText =
      typeof rpcClient?.call === "function"
        ? async (text: string): Promise<boolean> => {
            if (typeof text !== "string" || text.length === 0) {
              return false;
            }
            try {
              const res = await rpcClient.call("app.copyText", { text });
              return Boolean(res?.copied);
            } catch {
              return false;
            }
          }
        : undefined;
    if (localeService === undefined && host === undefined) {
      return {
        surface: "full-page",
        updateChannel: "dsh",
        ...(rpcCopyText !== undefined ? { copyText: rpcCopyText } : {}),
      };
    }
    const initialLocale = host?.locale ?? localeService?.getSnapshot?.().active;
    const subscribeLocale =
      host?.subscribeLocale ??
      (typeof localeService?.subscribe === "function" &&
      typeof localeService?.getSnapshot === "function"
        ? (listener: (nextLocale: string) => void) =>
            localeService.subscribe!(() => {
              const next = localeService.getSnapshot!().active;
              if (typeof next === "string" && next.length > 0) {
                listener(next);
              }
            })
        : undefined);
    return {
      surface: "full-page",
      updateChannel: "dsh",
      ...(rpcCopyText !== undefined ? { copyText: rpcCopyText } : {}),
      ...host,
      ...(initialLocale !== undefined ? { locale: initialLocale } : {}),
      ...(subscribeLocale !== undefined ? { subscribeLocale } : {}),
    };
  }, [host, localeService, rpcClient]);

  return jsx(PortableWikiWebShell, {
    ...rest,
    ...(useLocale !== undefined
      ? { useLocale: <T,>(selector: (snap: { readonly active: string }) => T) => useLocale(selector) }
      : {}),
    ...(mergedHost !== undefined ? { host: mergedHost } : {}),
  });
}
