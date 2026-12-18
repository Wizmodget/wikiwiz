/**
 * Calm Top-Right Header Controls & Quiet 7-Second Undo Toast (`D018`, `D019`, `D021`, `D022`, `D024`, `WOS-144`).
 *
 * Replaces `D015`'s manual `"N unsaved updates"` pill and `CommitWikiPopover` (retained below as
 * `@deprecated` shims for barrel compatibility) with:
 * - `SyncPausedPill` (`[ Sync paused ]` — muted amber, error-only, opens `Settings -> Storage & backup`)
 * - `ConnectedProjectsChip` (`[ N connected ]` — quiet muted chip, connected-only, opens `Settings -> Connections`)
 * - `SettingsTriggerButton` (`[ ⚙ ]` — opens Unified `SettingsModal`)
 * - `UndoToastBar` — non-blocking 7-second (`TWO_TIER_UNDO_QUIET_WINDOW_MS`) Undo toast for direct
 *   edits, auto-saved updates, proposal approvals, and non-destructive project removals.
 *
 * Hook discipline (`hooks-after-early-returns-bypass-naive-vnode-harness`): every hook is
 * declared before any conditional `return`.
 */

import { type JSX } from "react";

import type {
  WikiNode,
  WikiWizTranslateFn,
} from "../contracts.js";

function wikiSyncText(
  t: WikiWizTranslateFn | undefined,
  key: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  if (typeof t !== "function") {
    return key;
  }
  return params === undefined ? t(key) : t(key, params);
}

/**
 * Muted amber `[ Sync paused ]` header pill (`D018` §4, `D024` §3).
 *
 * Rendered strictly on sync failure (`paused` or `conflict`); clicking opens `Settings -> Storage & backup`.
 */
export function SyncPausedPill({
  t,
  onClick,
}: {
  readonly t?: WikiWizTranslateFn;
  readonly onClick: () => void;
}): JSX.Element {
  const label = wikiSyncText(t, "headerSyncPaused");
  const hint = wikiSyncText(t, "headerSyncPausedHint");
  return (
    <button
      type="button"
      className="ww-sync-paused-pill ww-no-drag"
      data-wikiweb-sync-paused-pill="true"
      aria-label={hint}
      title={hint}
      onClick={onClick}
    >
      <span className="ww-sync-paused-dot" aria-hidden="true" />
      <span className="ww-sync-paused-label">{label}</span>
    </button>
  );
}

/**
 * Quiet muted `[ N connected ]` header chip (`D021` §2, `D024` §3).
 *
 * Rendered strictly when `count > 0`; clicking opens `Settings -> Connections`.
 */
export function ConnectedProjectsChip({
  t,
  count,
  tooltip,
  onClick,
}: {
  readonly t?: WikiWizTranslateFn;
  readonly count: number;
  readonly tooltip?: string | null;
  readonly onClick: () => void;
}): JSX.Element {
  const label =
    count === 1
      ? wikiSyncText(t, "headerConnectedOne")
      : wikiSyncText(t, "headerConnectedMany", { count });
  return (
    <button
      type="button"
      className="ww-connected-chip ww-no-drag"
      data-wikiweb-connected-chip="true"
      data-connected-count={String(count)}
      aria-label={tooltip ?? label}
      title={tooltip ?? label}
      onClick={onClick}
    >
      <span className="ww-connected-chip-label">{label}</span>
    </button>
  );
}

/**
 * Quiet `[ ⚙ ]` toolbar trigger opening Unified `SettingsModal` (`D024` §1, §3).
 */
export function SettingsTriggerButton({
  open,
  t,
  onToggle,
}: {
  readonly open: boolean;
  readonly t?: WikiWizTranslateFn;
  readonly onToggle: () => void;
}): JSX.Element {
  const label = wikiSyncText(t, "headerSettingsLabel");
  return (
    <button
      type="button"
      className="ww-settings-trigger ww-no-drag"
      data-wikiwiz-settings-trigger="true"
      data-settings-open={open ? "true" : "false"}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open ? "true" : "false"}
      onClick={onToggle}
    >
      <svg
        viewBox="0 0 24 24"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    </button>
  );
}

export type ShellUndoToastAction =
  | {
      readonly kind: "change";
      readonly changeId: string | null;
      readonly nodeId?: string;
      readonly workspacePath?: string;
      readonly fallbackNode?: WikiNode | null;
    }
  | {
      readonly kind: "workspace-remove";
      readonly workspacePath: string;
      readonly name: string;
      readonly siloId?: string;
      readonly collectionId?: string;
    };

export interface ShellUndoToastState {
  readonly id: number;
  readonly status: "pending" | "restored";
  readonly message: string;
  readonly action: ShellUndoToastAction;
  readonly busy: boolean;
  readonly error: string | null;
}

/**
 * Quiet non-blocking ~7-second Undo toast (`D018` §4, `D019`, `D022` §2).
 */
export function UndoToastBar({
  toast,
  t,
  onUndo,
  onDismiss,
}: {
  readonly toast: ShellUndoToastState;
  readonly t?: WikiWizTranslateFn;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}): JSX.Element {
  const undoLabel = wikiSyncText(t, "undoToastUndoAction");
  const dismissLabel = wikiSyncText(t, "undoToastDismiss");
  const canUndo =
    toast.status === "pending" &&
    (toast.action.kind === "workspace-remove" ||
      toast.action.changeId !== null ||
      toast.action.fallbackNode != null);

  return (
    <div
      className="ww-undo-toast"
      role="status"
      aria-live="polite"
      data-wikiwiz-undo-toast="true"
      data-undo-toast-kind={toast.action.kind}
      data-undo-toast-status={toast.status}
      data-undo-change-id={toast.action.kind === "change" ? (toast.action.changeId ?? "") : ""}
    >
      <div className="ww-undo-toast-body">
        <span className="ww-undo-toast-message" data-undo-toast-message="true">
          {toast.message}
        </span>
        {toast.error !== null ? (
          <span className="ww-undo-toast-error" role="alert" data-undo-toast-error="true">
            {toast.error}
          </span>
        ) : null}
      </div>
      <div className="ww-undo-toast-actions">
        {canUndo ? (
          <button
            type="button"
            className="ww-undo-toast-btn"
            data-undo-toast-action="undo"
            disabled={toast.busy}
            onClick={onUndo}
          >
            {undoLabel}
          </button>
        ) : null}
        <button
          type="button"
          className="ww-undo-toast-close"
          data-undo-toast-action="dismiss"
          aria-label={dismissLabel}
          title={dismissLabel}
          disabled={toast.busy}
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
    </div>
  );
}
