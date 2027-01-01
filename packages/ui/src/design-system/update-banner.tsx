/**
 * Subtle Dismissible Update Notice & 1-Click Upgrade Bar (`D016`, `WOS-117`, `WOS-200`, `WOS-210`).
 *
 * Matches Tab 1 of `docs/mockups/sprint-19-auto-update-flow.html`:
 * - Strictly zero-noise when `phase === "idle"` and `status` is `"up-to-date"`, `"disabled"`,
 *   `"offline"`, or `"error"`.
 * - Drops redundant `"WikiWiz"` prefix (`v1.0.2 available`).
 * - Never renders `upgradeHint` alongside `upgradeCommand` (`npm install -g wikiwiz` appears once).
 * - Renders all 5 lifecycle states: `available` (1-click `Update`), `updating`, `restart-required`
 *   (`Reload window` or `Restart editor to apply.`), `fallback` (command chip / local source /
 *   Plugin Manager / `Open Extensions`), and `error` (`Copy` + `Retry`).
 * - Uses shared honest 4-tier `copyTextToClipboard` (`./clipboard.js`, `WOS-212`).
 * - Hook discipline (`hooks-after-early-returns-bypass-naive-vnode-harness`): every React hook is
 *   declared unconditionally before any early `return`.
 */

import { type JSX, type MouseEvent, useEffect, useRef, useState } from "react";
import type {
  AppCheckUpdateResult,
  UpdateApplyResult,
  WikiWizTranslateFn,
  WikiWizTranslateParams,
} from "../contracts.js";
import { copyTextToClipboard, type HostCopyTextFn } from "./clipboard.js";

const COPY_RESET_MS = 1800;

export type UpdateLifecyclePhase = "idle" | "updating" | "restart-required" | "error";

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
 * `offline`, `error`, missing `latestVersion`, or dismissed state (when `phase === "idle"`).
 */
export function shouldShowUpdateBanner(
  result: AppCheckUpdateResult | null | undefined,
  dismissed: boolean,
  phase: UpdateLifecyclePhase = "idle",
): boolean {
  if (phase === "updating" || phase === "restart-required" || phase === "error") {
    return !dismissed || phase === "updating";
  }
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
  /** Optional host-native or host-RPC clipboard bridge (`WOS-212`). */
  readonly copyText?: HostCopyTextFn;
  /** Prefer `copyText` ahead of browser Clipboard APIs (e.g. VS Code Webviews). */
  readonly preferHostCopyFirst?: boolean;
  /** Lifted update lifecycle state shared with `Settings -> Updates` (`WOS-200`, `WOS-210`). */
  readonly phase?: UpdateLifecyclePhase;
  readonly applyResult?: UpdateApplyResult | null;
  readonly errorMessage?: string | null;
  readonly compact?: boolean;
  readonly onApplyUpdate?: () => void | Promise<void>;
  readonly onReloadHostWindow?: () => void | Promise<void>;
  readonly onOpenExtensionsView?: () => void | Promise<void>;
}

/**
 * Calm, deduplicated dismissible update bar (`D016`, `WOS-117`, `WOS-200`, `WOS-210`).
 */
export function UpdateBanner({
  result,
  dismissed = false,
  t,
  onDismiss,
  openExternalUrl,
  copyText,
  preferHostCopyFirst,
  phase = "idle",
  applyResult = null,
  errorMessage = null,
  compact = false,
  onApplyUpdate,
  onReloadHostWindow,
  onOpenExtensionsView,
}: UpdateBannerProps): JSX.Element | null {
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cmdRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  if (!shouldShowUpdateBanner(result, dismissed, phase)) {
    return null;
  }

  const latestVersion = (
    applyResult?.installedVersion ??
    result?.latestVersion ??
    ""
  ).trim();
  const displayVersion = latestVersion || (result?.currentVersion ?? "").trim();
  const hasExplicitManualCommand =
    result !== null &&
    result !== undefined &&
    Object.prototype.hasOwnProperty.call(result, "manualUpgradeCommand") &&
    result.manualUpgradeCommand !== undefined;
  const commandCandidate =
    applyResult !== null && applyResult !== undefined
      ? applyResult.manualFallbackCommand
      : hasExplicitManualCommand
        ? result.manualUpgradeCommand
        : (result?.upgradeCommand ?? null);
  const upgradeCommand =
    typeof commandCandidate === "string" && commandCandidate.trim().length > 0
      ? commandCandidate.trim()
      : null;
  const upgradeHint =
    typeof result?.upgradeHint === "string"
      ? result.upgradeHint.replace(/`/gu, "").trim()
      : "";
  const releaseCandidate = result?.releaseNotesUrl ?? result?.releaseUrl ?? null;
  const releaseUrl =
    typeof releaseCandidate === "string" && releaseCandidate.trim().length > 0
      ? releaseCandidate.trim()
      : null;
  const canSelfUpdate =
    result?.canSelfUpdate === true && typeof onApplyUpdate === "function";
  const canReload =
    typeof onReloadHostWindow === "function" && applyResult?.canReloadHost !== false;
  const provenance = applyResult?.installProvenance ?? result?.installProvenance;

  const handleCopyCommand = (): void => {
    if (!upgradeCommand) {
      return;
    }
    void copyTextToClipboard(upgradeCommand, {
      hostCopyText: copyText,
      preferHostFirst: preferHostCopyFirst,
      fallbackSelectElement: cmdRef.current,
    }).then((ok) => {
      if (!mountedRef.current || !ok) {
        return;
      }
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCopied(false);
        }
        copyTimerRef.current = null;
      }, COPY_RESET_MS);
    });
  };

  const handleReleaseClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (releaseUrl && typeof openExternalUrl === "function") {
      event.preventDefault();
      void openExternalUrl(releaseUrl);
    }
  };

  const releaseNotesLink = releaseUrl ? (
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
  ) : null;

  const dismissButton = (
    <button
      type="button"
      className="ww-update-banner-dismiss-icon"
      aria-label={bannerText(t, "updateBannerDismiss", "Dismiss update notice")}
      data-wikiwiz-update-action="dismiss"
      onClick={onDismiss}
    >
      ×
    </button>
  );

  const commandChip = upgradeCommand ? (
    <span className="ww-update-banner-cmd-wrap">
      <code
        ref={(el) => {
          cmdRef.current = el;
        }}
        className="ww-update-banner-cmd"
        data-wikiwiz-update-command="true"
      >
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
  ) : null;

  // State 2: Updating in progress (single calm status row, no dismiss).
  if (phase === "updating") {
    return (
      <div
        className="ww-update-banner"
        role="status"
        aria-live="polite"
        data-wikiwiz-update-banner="true"
        data-update-phase="updating"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          <div className="ww-ub-left">
            <span className="ww-pulse-dot" aria-hidden="true" />
            <span className="ww-update-banner-title">
              {bannerText(t, "updateBannerUpdating", "Updating to v{version}…", {
                version: displayVersion,
              })}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // State 3: Restart required (success surface with Reload window or restart notice).
  if (phase === "restart-required") {
    const restartDetail =
      applyResult?.restartHint && applyResult.restartHint.trim().length > 0
        ? applyResult.restartHint.trim()
        : bannerText(t, "updateBannerRestartEditor", "Restart editor to apply.");
    return (
      <div
        className="ww-update-banner ww-ub-tone-success"
        role="status"
        data-wikiwiz-update-banner="true"
        data-update-phase="restart-required"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          <div className="ww-ub-left">
            <span className="ww-update-banner-title">
              {bannerText(t, "updateBannerUpdated", "Updated to v{version}", {
                version: displayVersion,
              })}
            </span>
            {!canReload ? (
              <span className="ww-ub-detail">· {restartDetail}</span>
            ) : null}
          </div>
          <div className="ww-ub-right">
            {canReload ? (
              <button
                type="button"
                className="ww-ub-btn ww-ub-btn-primary"
                data-wikiwiz-update-action="reload-window"
                onClick={() => {
                  void onReloadHostWindow?.();
                }}
              >
                {bannerText(t, "updateBannerReloadWindow", "Reload window")}
              </button>
            ) : null}
            {dismissButton}
          </div>
        </div>
      </div>
    );
  }

  // State 5: Error + Retry (clean intentional 2-row layout).
  if (phase === "error") {
    const detailText =
      (errorMessage && errorMessage.trim().length > 0
        ? errorMessage.trim()
        : applyResult?.error && applyResult.error.trim().length > 0
          ? applyResult.error.trim()
          : "");
    return (
      <div
        className="ww-update-banner ww-ub-tone-error"
        role="alert"
        data-wikiwiz-update-banner="true"
        data-update-phase="error"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          <div className="ww-ub-left">
            <span className="ww-update-banner-title">
              {bannerText(t, "updateBannerFailed", "Update failed")}
            </span>
            {detailText.length > 0 ? (
              <span className="ww-ub-detail" data-wikiwiz-update-error="true">
                · {detailText}
              </span>
            ) : null}
          </div>
          <div className="ww-ub-right">{dismissButton}</div>
        </div>
        <div className="ww-ub-row-bottom">
          {commandChip ?? <span />}
          <div className="ww-ub-right">
            {!compact ? releaseNotesLink : null}
            {typeof onApplyUpdate === "function" ? (
              <button
                type="button"
                className="ww-ub-btn"
                data-wikiwiz-update-action="retry-update"
                onClick={() => {
                  void onApplyUpdate();
                }}
              >
                {bannerText(t, "updateBannerRetry", "Retry")}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const titleNode = (
    <span className="ww-update-banner-title">
      {bannerText(t, "updateBannerTitle", "v{version} available", {
        version: displayVersion,
      })}
    </span>
  );

  // State 1: 1-click Update available.
  if (canSelfUpdate) {
    return (
      <div
        className="ww-update-banner"
        role="status"
        data-wikiwiz-update-banner="true"
        data-update-phase="available"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          <div className="ww-ub-left">{titleNode}</div>
          <div className="ww-ub-right">
            {releaseNotesLink}
            <button
              type="button"
              className="ww-ub-btn ww-ub-btn-primary"
              data-wikiwiz-update-action="apply-update"
              onClick={() => {
                void onApplyUpdate?.();
              }}
            >
              {bannerText(t, "updateBannerUpdateAction", "Update")}
            </button>
            {dismissButton}
          </div>
        </div>
      </div>
    );
  }

  // State 4a: VS Code sideload / manual extension update action.
  if (provenance === "vscode" && typeof onOpenExtensionsView === "function" && !upgradeCommand) {
    return (
      <div
        className="ww-update-banner"
        role="status"
        data-wikiwiz-update-banner="true"
        data-update-phase="fallback"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          <div className="ww-ub-left">{titleNode}</div>
          <div className="ww-ub-right">
            {releaseNotesLink}
            <button
              type="button"
              className="ww-ub-btn"
              data-wikiwiz-update-action="open-extensions"
              onClick={() => {
                void onOpenExtensionsView();
              }}
            >
              {bannerText(t, "updateBannerOpenExtensions", "Open Extensions")}
            </button>
            {dismissButton}
          </div>
        </div>
      </div>
    );
  }

  // State 4b: Read-only npm / npx / pnpm fallback (single command chip, zero repeated prose;
  // never shown for `source-checkout` or `dsh`, which belong in State 4c).
  if (upgradeCommand && provenance !== "source-checkout" && provenance !== "dsh") {
    if (compact) {
      return (
        <div
          className="ww-update-banner"
          role="status"
          data-wikiwiz-update-banner="true"
          data-update-phase="fallback"
          data-update-latest-version={displayVersion}
        >
          <div className="ww-ub-row">
            {titleNode}
            <div className="ww-ub-right">
              {releaseNotesLink}
              {dismissButton}
            </div>
          </div>
          <div className="ww-ub-row-bottom">{commandChip}</div>
        </div>
      );
    }
    return (
      <div
        className="ww-update-banner"
        role="status"
        data-wikiwiz-update-banner="true"
        data-update-phase="fallback"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          <div className="ww-ub-left">
            {titleNode}
            {commandChip}
          </div>
          <div className="ww-ub-right">
            {releaseNotesLink}
            {dismissButton}
          </div>
        </div>
      </div>
    );
  }

  // State 4c: Local source / DSH Plugin Manager / plain hint (no command chip).
  const fallbackNote =
    provenance === "source-checkout"
      ? bannerText(t, "updateBannerLocalSource", "Installed from local source.")
      : provenance === "dsh"
        ? bannerText(t, "updateBannerPluginManager", "Update in Plugin Manager.")
        : upgradeHint;

  if (compact && fallbackNote.length > 0) {
    return (
      <div
        className="ww-update-banner"
        role="status"
        data-wikiwiz-update-banner="true"
        data-update-phase="fallback"
        data-update-latest-version={displayVersion}
      >
        <div className="ww-ub-row">
          {titleNode}
          <div className="ww-ub-right">
            {releaseNotesLink}
            {dismissButton}
          </div>
        </div>
        <div className="ww-ub-row-bottom">
          <span className="ww-ub-detail" data-wikiwiz-update-hint="true">
            {fallbackNote}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="ww-update-banner"
      role="status"
      data-wikiwiz-update-banner="true"
      data-update-phase="fallback"
      data-update-latest-version={displayVersion}
    >
      <div className="ww-ub-row">
        <div className="ww-ub-left">
          {titleNode}
          {fallbackNote.length > 0 ? (
            <span className="ww-ub-detail" data-wikiwiz-update-hint="true">
              · {fallbackNote}
            </span>
          ) : null}
        </div>
        <div className="ww-ub-right">
          {releaseNotesLink}
          {dismissButton}
        </div>
      </div>
    </div>
  );
}
