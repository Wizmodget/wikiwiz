/**
 * Subtle Dismissible `"Update available"` Notice (`D016`, `WOS-117`).
 *
 * Strictly zero-noise when `status` is `"up-to-date"`, `"disabled"`, `"offline"`, or `"error"`.
 * Renders a calm inline bar (zero pop-up modal interruption, `ng-v1-cut-line-boundaries` §5)
 * only when `status === "update-available"` and `latestVersion` is present, surfacing
 * host-appropriate upgrade steps (`upgradeHint`, copyable `upgradeCommand`, and `releaseUrl`).
 *
 * Hook discipline (`hooks-after-early-returns-bypass-naive-vnode-harness`): every React hook is
 * declared unconditionally before any early `return`.
 */

import { type JSX, type MouseEvent, useEffect, useRef, useState } from "react";
import type {
  AppCheckUpdateResult,
  WikiWizTranslateFn,
  WikiWizTranslateParams,
} from "../contracts.js";

const COPY_RESET_MS = 1800;

function interpolateFallback(template: string, params?: WikiWizTranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/gu, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

function bannerText(
  t: WikiWizTranslateFn | undefined,
  key: string,
  fallback: string,
  params?: WikiWizTranslateParams,
): string {
  if (typeof t === "function") {
    const resolved = t(key, params);
    if (resolved && resolved !== key) {
      return resolved;
    }
  }
  return interpolateFallback(fallback, params);
}

/**
 * Pure visibility predicate for `UpdateBanner`: strictly `false` for `up-to-date`, `disabled`,
 * `offline`, `error`, missing `latestVersion`, or dismissed state.
 */
export function shouldShowUpdateBanner(
  result: AppCheckUpdateResult | null | undefined,
  dismissed: boolean,
): boolean {
  if (dismissed || !result) {
    return false;
  }
  return (
    result.status === "update-available" &&
    typeof result.latestVersion === "string" &&
    result.latestVersion.trim().length > 0
  );
}

export interface UpdateBannerProps {
  readonly result: AppCheckUpdateResult | null | undefined;
  readonly dismissed?: boolean;
  readonly t?: WikiWizTranslateFn;
  readonly onDismiss: () => void;
  readonly openExternalUrl?: (url: string) => void | Promise<void>;
}

/**
 * Calm, dismissible `"Update available (vX.Y.Z)"` inline bar (`D016`, `WOS-117`).
 */
export function UpdateBanner({
  result,
  dismissed = false,
  t,
  onDismiss,
  openExternalUrl,
}: UpdateBannerProps): JSX.Element | null {
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  if (!shouldShowUpdateBanner(result, dismissed) || !result) {
    return null;
  }

  const latestVersion = (result.latestVersion ?? "").trim();
  const upgradeCommand =
    typeof result.upgradeCommand === "string" && result.upgradeCommand.trim().length > 0
      ? result.upgradeCommand.trim()
      : null;
  const upgradeHint =
    typeof result.upgradeHint === "string"
      ? result.upgradeHint.replace(/`/gu, "").trim()
      : "";
  const releaseUrl =
    typeof result.releaseUrl === "string" && result.releaseUrl.trim().length > 0
      ? result.releaseUrl.trim()
      : null;

  const handleCopyCommand = (): void => {
    if (!upgradeCommand) {
      return;
    }
    const clipboard =
      typeof globalThis.navigator !== "undefined" ? globalThis.navigator.clipboard : undefined;
    if (clipboard && typeof clipboard.writeText === "function") {
      void clipboard.writeText(upgradeCommand).catch(() => {});
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, COPY_RESET_MS);
  };

  const handleReleaseClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (releaseUrl && typeof openExternalUrl === "function") {
      event.preventDefault();
      void openExternalUrl(releaseUrl);
    }
  };

  return (
    <div
      className="ww-update-banner"
      role="status"
      data-wikiwiz-update-banner="true"
      data-update-latest-version={latestVersion}
    >
      <div className="ww-update-banner-main">
        <span className="ww-update-banner-title">
          {bannerText(t, "updateBannerTitle", "Update available (v{version})", {
            version: latestVersion,
          })}
        </span>
        {upgradeHint.length > 0 ? (
          <span className="ww-update-banner-hint" data-wikiwiz-update-hint="true">
            {upgradeHint}
          </span>
        ) : null}
        {upgradeCommand ? (
          <span className="ww-update-banner-cmd-wrap">
            <code className="ww-update-banner-cmd" data-wikiwiz-update-command="true">
              {upgradeCommand}
            </code>
            <button
              type="button"
              className="ww-update-banner-copy"
              data-wikiwiz-update-action="copy-command"
              onClick={handleCopyCommand}
            >
              {copied
                ? bannerText(t, "updateBannerCopied", "Copied")
                : bannerText(t, "updateBannerCopy", "Copy")}
            </button>
          </span>
        ) : null}
      </div>

      <div className="ww-update-banner-actions">
        {releaseUrl ? (
          <a
            className="ww-update-banner-link"
            href={releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-wikiwiz-update-action="release-notes"
            onClick={handleReleaseClick}
          >
            {bannerText(t, "updateBannerReleaseNotes", "Release notes")}
          </a>
        ) : null}
        <button
          type="button"
          className="ww-update-banner-dismiss"
          aria-label={bannerText(t, "updateBannerDismiss", "Dismiss update notice")}
          data-wikiwiz-update-action="dismiss"
          onClick={onDismiss}
        >
          {bannerText(t, "updateBannerDismissShort", "Dismiss")}
        </button>
      </div>
    </div>
  );
}
