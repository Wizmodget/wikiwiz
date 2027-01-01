/**
 * Custom Sidebar Project Selector, Quiet Settings Pill, Non-Local Provenance Pill &
 * Backward-Compatible `WorkspaceBoundariesPopover` (`D012`, `D016`, `D021`, `D022`, `WOS-82`, `WOS-116`, `WOS-142`).
 *
 * Zero-dependency, token-pure controls built from plain semantic elements and
 * `--dsw-alias-*` / `--ww-*` custom properties so `@wikiwiz/ui` renders identically across
 * DSH, Code-OSS `.vsix`, and Antigravity MCP Apps.
 *
 * Hook discipline (`hooks-after-early-returns-bypass-naive-vnode-harness`): every React hook is
 * declared before any conditional `return`.
 */

import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import type {
  DiscoveredOpenFolder,
  NodeOriginKind,
  WikiWizCollectionSummary,
  WikiWizRpcClient,
  WikiWizSiloSummary,
  WikiWizTranslateFn,
  WorkspaceConfigureBoundaryParams,
  WorkspaceConfigureBoundaryResult,
  WorkspaceRegisterResult,
  WorkspaceRenameResult,
  WorkspaceSummary,
  WorkspaceUnregisterResult,
} from "../contracts.js";
import { containsDomNode } from "./custom-dropdown.js";
import { isImeComposingEvent } from "./keyboard.js";
import {
  boundaryText,
  describeBoundaryPill,
  describeDocumentOrigin,
  describeWorkspaceConnectionIndicator,
  switcherLifecycleText,
  type SwitcherLifecycleTextKey,
} from "./workspace-boundary.js";

/** Crisp `12px` stroke chevron (`spec-human-ui-and-reading-ergonomics`: `strokeWidth="1.5"`). */
function ControlChevron({ expanded = false }: { readonly expanded?: boolean }): JSX.Element {
  return (
    <svg
      className="ww-control-chevron"
      data-expanded={expanded ? "true" : "false"}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 4.5 L6 7.5 L9 4.5" />
    </svg>
  );
}

/** Quiet universal interlocked chain-link icon (`D021` §2, `D022` §1). */
function ChainLinkIcon({ title }: { readonly title?: string | null }): JSX.Element {
  return (
    <span
      className="ww-project-switcher-link-icon"
      data-switcher-link-icon="true"
      title={title ?? undefined}
      aria-label={title ?? undefined}
    >
      <svg
        viewBox="0 0 16 16"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6.5 9.5a3.2 3.2 0 0 0 4.5.3l1.7-1.7a3.2 3.2 0 0 0-4.5-4.5L7.2 4.6" />
        <path d="M9.5 6.5a3.2 3.2 0 0 0-4.5-.3L3.3 7.9a3.2 3.2 0 0 0 4.5 4.5l1-1" />
      </svg>
    </span>
  );
}

function describeActionError(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return String(err);
}

function normalizePathKey(input: string): string {
  return input.trim().replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
}

function isZhTranslator(t: WikiWizTranslateFn | undefined): boolean {
  if (typeof t !== "function") {
    return false;
  }
  const probe = t("workspaceSelectLabel");
  return typeof probe === "string" && /[\u4e00-\u9fff]/u.test(probe);
}

function switcherCopy(
  t: WikiWizTranslateFn | undefined,
  isZh: boolean,
  key: SwitcherLifecycleTextKey,
  params?: Parameters<typeof boundaryText>[2],
): string {
  return switcherLifecycleText(t, isZh, key, params);
}

/**
 * `D022` §1: The sidebar project switcher stays visible even when only 1 project exists
 * (`switcher_always_visible_for_single_project: true`).
 */
export function shouldShowWorkspaceSwitcher(
  _workspaces?: readonly WorkspaceSummary[] | null,
): boolean {
  return true;
}

/**
 * Subtle non-local provenance pill (`Shared · <Org>` / `Linked · <Project>`).
 *
 * Renders nothing for local documents so the reader header and every dense row stay unchanged
 * unless a document is genuinely shared from a parent project or linked from another project.
 */
export function DocumentOriginPill({
  t,
  originKind,
  originWorkspaceName,
  variant = "reader",
}: {
  readonly t?: WikiWizTranslateFn;
  readonly originKind?: NodeOriginKind | null;
  readonly originWorkspaceName?: string | null;
  readonly variant?: "reader" | "row";
}): JSX.Element | null {
  const descriptor = describeDocumentOrigin(originKind, originWorkspaceName);
  if (!descriptor) {
    return null;
  }
  const label =
    variant === "row"
      ? boundaryText(t, descriptor.shortLabelKey)
      : boundaryText(t, descriptor.labelKey, descriptor.labelParams);
  return (
    <span
      className={variant === "row" ? "ww-origin-pill ww-origin-pill-row" : "ww-origin-pill"}
      data-doc-origin-pill="true"
      data-origin-kind={descriptor.originKind}
      data-origin-variant={variant}
      title={boundaryText(t, "originPillLabel")}
      aria-label={boundaryText(t, "originPillLabel")}
    >
      {label}
    </span>
  );
}

/**
 * Quiet settings/sharing status pill: *Private*, *Shared from* `<Parent>`,
 * `<N>` *linked projects*, or combined `<Parent> + <N> linked`.
 *
 * Retained for backwards compatibility (`D021` hides it in the shell header).
 */
export function BoundaryStatusPill({
  t,
  workspace,
  open,
  quiet = false,
  onToggle,
}: {
  readonly t?: WikiWizTranslateFn;
  readonly workspace: WorkspaceSummary | null | undefined;
  readonly open: boolean;
  readonly quiet?: boolean;
  readonly onToggle: () => void;
}): JSX.Element {
  const descriptor = describeBoundaryPill(workspace);
  const label = boundaryText(t, descriptor.labelKey, descriptor.labelParams);
  return (
    <button
      type="button"
      className="ww-boundary-pill ww-no-drag"
      data-wikiweb-boundary-pill="true"
      data-boundary-mode={descriptor.mode}
      data-boundary-open={open ? "true" : "false"}
      data-boundary-quiet={quiet ? "true" : "false"}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${boundaryText(t, "boundaryPillLabel")}: ${label}`}
      title={boundaryText(t, "boundaryPillLabel")}
      onClick={onToggle}
    >
      <span className="ww-boundary-pill-dot" aria-hidden="true" />
      <span className="ww-boundary-pill-label">{label}</span>
      <span className="ww-boundary-pill-caret" aria-hidden="true">
        <ControlChevron expanded={open} />
      </span>
    </button>
  );
}

export interface WorkspaceSwitcherControlsProps {
  readonly t?: WikiWizTranslateFn;
  readonly rpc?: WikiWizRpcClient | null;
  readonly workspaces: readonly WorkspaceSummary[];
  /** Retained optional for caller compatibility (`spaces_and_groups_deferred_post_v1: true`). */
  readonly collections?: readonly WikiWizCollectionSummary[] | undefined;
  /** Retained optional for caller compatibility (`spaces_and_groups_deferred_post_v1: true`). */
  readonly silos?: readonly WikiWizSiloSummary[] | undefined;
  /** Retained optional for caller compatibility. */
  readonly activeSiloId?: string | undefined;
  readonly activeWorkspacePath: string;
  /** Retained optional for caller compatibility. */
  readonly workspaceSiloId?: string | undefined;
  /** Compact `<= 720px` header pill variant (`D022` §5, full Rename/Remove parity). */
  readonly compact?: boolean;
  /** Optional pre-discovered host-open folders (otherwise fetched via `rpc.discoverOpenFolders`). */
  readonly discoveredFolders?: readonly DiscoveredOpenFolder[];
  /** Optional override indicating whether the host supports a native OS folder picker. */
  readonly supportsNativePicker?: boolean;
  readonly onSelectWorkspace: (workspacePath: string) => void;
  /** Retained optional for caller compatibility. */
  readonly onSelectSilo?: (siloId: string) => void;
  readonly onWorkspaceRegistered?: (result: WorkspaceRegisterResult) => void;
  readonly onWorkspaceRenamed?: (result: WorkspaceRenameResult) => void;
  readonly onWorkspaceRemoved?: (
    result: WorkspaceUnregisterResult,
    workspace: WorkspaceSummary,
  ) => void;
  readonly onRenameWorkspace?: (
    workspace: WorkspaceSummary,
    newName: string,
  ) => void | Promise<void>;
  readonly onRemoveWorkspace?: (workspace: WorkspaceSummary) => void | Promise<void>;
  readonly onOpenDiscoveredFolder?: (folder: DiscoveredOpenFolder) => void | Promise<void>;
}

/**
 * Custom zero-dependency Project Switcher (`D021`, `D022`, `WOS-142`).
 *
 * - Always visible even when 1 project exists (`switcher_always_visible_for_single_project: true`).
 * - Uniform single-line rows with a quiet universal chain-link icon when connected, zero Spaces/Groups
 *   (`spaces_and_groups_deferred_post_v1: true`), and zero `"Manage connections…"` link.
 * - Single flush-right `24px` trailing slot per row (`✓` swaps to `···` on hover/focus/menu-open on
 *   the active row; `···` flush right on inactive rows with zero empty checkmark gutter).
 * - Inline **Rename** and strictly non-destructive **Remove from WikiWiz** on both desktop and
 *   compact (`<= 720px`) viewports.
 * - Host-open folder discovery (`Open in this window`) + single-click `Add project` opening the
 *   native OS folder picker (manual path entry is retired on desktop hosts and shown only as a
 *   remote/headless fallback when no native picker is available).
 */
export function WorkspaceSwitcherControls({
  t,
  rpc,
  workspaces,
  activeWorkspacePath,
  compact = false,
  discoveredFolders: propDiscoveredFolders,
  supportsNativePicker: propSupportsNativePicker,
  onSelectWorkspace,
  onWorkspaceRegistered,
  onWorkspaceRenamed,
  onWorkspaceRemoved,
  onRenameWorkspace,
  onRemoveWorkspace,
  onOpenDiscoveredFolder,
}: WorkspaceSwitcherControlsProps): JSX.Element {
  const isZh = isZhTranslator(t);
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);

  // Row hover/focus/menu/rename/remove states
  const [hoveredRowPath, setHoveredRowPath] = useState<string | null>(null);
  const [focusedRowPath, setFocusedRowPath] = useState<string | null>(null);
  const [rowMenuPath, setRowMenuPath] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>("");
  const [renameBusy, setRenameBusy] = useState<boolean>(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmRemovePath, setConfirmRemovePath] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState<boolean>(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  // Add project & zero-path discovery states (`addingMode` is only used on remote/headless hosts
  // without a native OS folder picker).
  const [addingMode, setAddingMode] = useState<boolean>(false);
  const [addPath, setAddPath] = useState<string>("");
  const [addName, setAddName] = useState<string>("");
  const [adding, setAdding] = useState<boolean>(false);
  const [pickingFolder, setPickingFolder] = useState<boolean>(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [fetchedFolders, setFetchedFolders] = useState<readonly DiscoveredOpenFolder[]>([]);
  const [discoveredSupportsNativePicker, setDiscoveredSupportsNativePicker] = useState<
    boolean | undefined
  >(undefined);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const flatWorkspaces = useMemo(() => [...workspaces], [workspaces]);

  const activeWorkspace = useMemo(
    () =>
      flatWorkspaces.find((workspace) => workspace.workspacePath === activeWorkspacePath) ??
      flatWorkspaces[0] ??
      null,
    [flatWorkspaces, activeWorkspacePath],
  );

  const activeConnectionIndicator = useMemo(
    () => describeWorkspaceConnectionIndicator(activeWorkspace, flatWorkspaces, t),
    [activeWorkspace, flatWorkspaces, t],
  );

  const effectiveSupportsNativePicker = useMemo(() => {
    if (propSupportsNativePicker !== undefined) {
      return propSupportsNativePicker;
    }
    if (discoveredSupportsNativePicker !== undefined) {
      return discoveredSupportsNativePicker;
    }
    return typeof rpc?.pickFolder === "function";
  }, [propSupportsNativePicker, discoveredSupportsNativePicker, rpc]);

  const registeredPathKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const ws of flatWorkspaces) {
      keys.add(normalizePathKey(ws.workspacePath));
      const storageConfig = ws.storageConfig as
        | (NonNullable<WorkspaceSummary["storageConfig"]> & { readonly projectRoot?: string })
        | undefined;
      if (
        typeof storageConfig?.projectRoot === "string" &&
        storageConfig.projectRoot.trim().length > 0
      ) {
        keys.add(normalizePathKey(storageConfig.projectRoot));
      }
      if (
        typeof storageConfig?.managedVaultPath === "string" &&
        storageConfig.managedVaultPath.trim().length > 0
      ) {
        keys.add(normalizePathKey(storageConfig.managedVaultPath));
      }
    }
    return keys;
  }, [flatWorkspaces]);

  const openWindowFolders = useMemo(() => {
    const raw = propDiscoveredFolders ?? fetchedFolders;
    return raw.filter(
      (folder) =>
        folder.alreadyRegistered !== true &&
        !registeredPathKeys.has(normalizePathKey(folder.folderPath)),
    );
  }, [propDiscoveredFolders, fetchedFolders, registeredPathKeys]);

  // Reset transient row state when closing the menu.
  const closeMenu = (): void => {
    setMenuOpen(false);
    setAddingMode(false);
    setHoveredRowPath(null);
    setFocusedRowPath(null);
    setRowMenuPath(null);
    setRenamingPath(null);
    setConfirmRemovePath(null);
    setRenameError(null);
    setRemoveError(null);
    setAddError(null);
  };

  // Fetch host-open folders & picker capability when the switcher menu opens.
  useEffect(() => {
    if (!menuOpen || propDiscoveredFolders !== undefined) {
      return undefined;
    }
    const discover = rpc?.discoverOpenFolders;
    if (typeof discover !== "function") {
      return undefined;
    }
    let cancelled = false;
    void discover({ includeInitialized: false })
      .then((res) => {
        if (cancelled || !mountedRef.current) {
          return;
        }
        setFetchedFolders(Array.isArray(res?.folders) ? res.folders : []);
        if (typeof res?.supportsNativePicker === "boolean") {
          setDiscoveredSupportsNativePicker(res.supportsNativePicker);
          if (!res.supportsNativePicker && flatWorkspaces.length === 0) {
            setAddingMode(true);
          }
        }
      })
      .catch(() => {
        // Degrade calmly if the host does not implement workspace.discoverOpenFolders yet.
      });
    return () => {
      cancelled = true;
    };
  }, [menuOpen, propDiscoveredFolders, rpc, flatWorkspaces.length]);

  useEffect(() => {
    if (!menuOpen) {
      return undefined;
    }
    const win = typeof globalThis.window !== "undefined" ? globalThis.window : undefined;
    const ownerDoc = (
      containerRef.current as unknown as { ownerDocument?: Document } | null
    )?.ownerDocument;
    const listenerHost =
      win && typeof win.addEventListener === "function"
        ? win
        : ownerDoc && typeof ownerDoc.addEventListener === "function"
          ? ownerDoc
          : null;
    if (!listenerHost) {
      return undefined;
    }
    const handleMouseDown = (event: { target?: unknown }): void => {
      if (!containsDomNode(containerRef.current, event.target)) {
        closeMenu();
      }
    };
    const handleKeyDown = (event: {
      key?: unknown;
      isComposing?: boolean;
      keyCode?: number;
      nativeEvent?: { isComposing?: boolean; keyCode?: number } | null;
      preventDefault?: () => void;
    }): void => {
      if (isImeComposingEvent(event)) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault?.();
        if (renamingPath !== null) {
          setRenamingPath(null);
          setRenameError(null);
          return;
        }
        if (confirmRemovePath !== null) {
          setConfirmRemovePath(null);
          setRemoveError(null);
          return;
        }
        if (rowMenuPath !== null) {
          setRowMenuPath(null);
          return;
        }
        if (addingMode && flatWorkspaces.length > 0) {
          setAddingMode(false);
          setAddError(null);
          return;
        }
        closeMenu();
      }
    };
    listenerHost.addEventListener("mousedown", handleMouseDown as EventListener);
    listenerHost.addEventListener("keydown", handleKeyDown as EventListener);
    return () => {
      listenerHost.removeEventListener("mousedown", handleMouseDown as EventListener);
      listenerHost.removeEventListener("keydown", handleKeyDown as EventListener);
    };
  }, [menuOpen, renamingPath, confirmRemovePath, rowMenuPath, addingMode, flatWorkspaces.length]);

  const openMenuAtActive = (): void => {
    const currentIndex = flatWorkspaces.findIndex(
      (workspace) => workspace.workspacePath === activeWorkspacePath,
    );
    setHighlightedIndex(currentIndex >= 0 ? currentIndex : 0);
    setMenuOpen(true);
    setAddingMode(flatWorkspaces.length === 0 && !effectiveSupportsNativePicker);
    setHoveredRowPath(null);
    setFocusedRowPath(null);
    setRowMenuPath(null);
    setRenamingPath(null);
    setConfirmRemovePath(null);
    setRenameError(null);
    setRemoveError(null);
    setAddError(null);
  };

  const selectWorkspaceAndClose = (workspacePath: string): void => {
    closeMenu();
    onSelectWorkspace(workspacePath);
  };

  const handleKeyDown = (event: {
    key?: unknown;
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number } | null;
    preventDefault?: () => void;
  }): void => {
    if (isImeComposingEvent(event)) {
      return;
    }
    const key = typeof event.key === "string" ? event.key : "";
    if (renamingPath !== null || confirmRemovePath !== null) {
      if (key === "Escape") {
        event.preventDefault?.();
        setRenamingPath(null);
        setConfirmRemovePath(null);
        setRenameError(null);
        setRemoveError(null);
      }
      return;
    }
    if (addingMode) {
      if (key === "Escape") {
        event.preventDefault?.();
        if (flatWorkspaces.length > 0) {
          setAddingMode(false);
          setAddError(null);
        } else {
          closeMenu();
        }
      }
      return;
    }
    if (!menuOpen) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        event.preventDefault?.();
        openMenuAtActive();
      }
      return;
    }
    const count = flatWorkspaces.length;
    if (key === "Escape") {
      event.preventDefault?.();
      if (rowMenuPath !== null) {
        setRowMenuPath(null);
      } else {
        closeMenu();
      }
      return;
    }
    if (rowMenuPath !== null || count === 0) {
      return;
    }
    if (key === "ArrowDown") {
      event.preventDefault?.();
      setHighlightedIndex((prev) => (prev + 1) % count);
      return;
    }
    if (key === "ArrowUp") {
      event.preventDefault?.();
      setHighlightedIndex((prev) => (prev - 1 + count) % count);
      return;
    }
    if (key === "Home") {
      event.preventDefault?.();
      setHighlightedIndex(0);
      return;
    }
    if (key === "End") {
      event.preventDefault?.();
      setHighlightedIndex(count - 1);
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault?.();
      const target = flatWorkspaces[highlightedIndex] ?? flatWorkspaces[0];
      if (target) {
        selectWorkspaceAndClose(target.workspacePath);
      }
    }
  };

  const registerFolderPath = async (folderPath: string, displayName?: string): Promise<void> => {
    const cleanPath = folderPath.trim();
    if (cleanPath.length === 0) {
      setAddError(boundaryText(t, "workspaceAddProjectPathRequired"));
      return;
    }
    const register = rpc?.registerWorkspace;
    if (typeof register !== "function") {
      setAddError(boundaryText(t, "workspaceAddProjectUnsupported"));
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      const trimmedName = displayName?.trim() ?? "";
      const result = await register({
        workspacePath: cleanPath,
        ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
      });
      if (!mountedRef.current) {
        return;
      }
      setAddPath("");
      setAddName("");
      closeMenu();
      onWorkspaceRegistered?.(result);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      setAddError(
        code === "UNIMPLEMENTED"
          ? boundaryText(t, "workspaceAddProjectUnsupported")
          : boundaryText(t, "workspaceAddProjectError", {
              message: describeActionError(err),
            }),
      );
    } finally {
      if (mountedRef.current) {
        setAdding(false);
      }
    }
  };

  const handleChooseFolder = async (): Promise<void> => {
    const pick = rpc?.pickFolder;
    if (typeof pick !== "function") {
      setAddingMode(true);
      return;
    }
    setPickingFolder(true);
    setAddError(null);
    try {
      const picked = await pick({
        title: boundaryText(t, "workspaceAddProjectTitle"),
      });
      if (!mountedRef.current) {
        return;
      }
      if (!picked.supportsNativePicker) {
        setDiscoveredSupportsNativePicker(false);
        setAddingMode(true);
        return;
      }
      if (picked.cancelled || !picked.folderPath) {
        return;
      }
      // Omit `picked.displayName` so `workspace.register` preserves an initialized vault's real
      // `.wikiwiz/config.yaml` name while still defaulting uninitialized folders from folder basename (`D022`).
      await registerFolderPath(picked.folderPath);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setAddError(
        boundaryText(t, "workspaceAddProjectError", {
          message: describeActionError(err),
        }),
      );
    } finally {
      if (mountedRef.current) {
        setPickingFolder(false);
      }
    }
  };

  const handleOpenDiscovered = async (folder: DiscoveredOpenFolder): Promise<void> => {
    if (typeof onOpenDiscoveredFolder === "function") {
      setAdding(true);
      setAddError(null);
      try {
        await onOpenDiscoveredFolder(folder);
        if (mountedRef.current) {
          closeMenu();
        }
      } catch (err) {
        if (mountedRef.current) {
          setAddError(
            boundaryText(t, "workspaceAddProjectError", {
              message: describeActionError(err),
            }),
          );
        }
      } finally {
        if (mountedRef.current) {
          setAdding(false);
        }
      }
      return;
    }
    await registerFolderPath(
      folder.folderPath,
      folder.alreadyInitialized ? undefined : folder.displayName,
    );
  };

  const handleRenameSubmit = async (workspace: WorkspaceSummary): Promise<void> => {
    const nextName = renameValue.trim();
    if (nextName.length === 0) {
      setRenameError(switcherCopy(t, isZh, "workspaceRenameRequired"));
      return;
    }
    if (typeof onRenameWorkspace === "function") {
      setRenameBusy(true);
      setRenameError(null);
      try {
        await onRenameWorkspace(workspace, nextName);
        if (!mountedRef.current) {
          return;
        }
        setRenamingPath(null);
        setRowMenuPath(null);
      } catch (err) {
        if (mountedRef.current) {
          setRenameError(
            switcherCopy(t, isZh, "workspaceRenameError", {
              message: describeActionError(err),
            }),
          );
        }
      } finally {
        if (mountedRef.current) {
          setRenameBusy(false);
        }
      }
      return;
    }
    const rename = rpc?.renameWorkspace;
    if (typeof rename !== "function") {
      setRenameError(
        switcherCopy(t, isZh, "workspaceRenameError", {
          message: "Unavailable in this build",
        }),
      );
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const result = await rename({
        workspacePath: workspace.workspacePath,
        workspaceId: workspace.workspaceId,
        name: nextName,
      });
      if (!mountedRef.current) {
        return;
      }
      setRenamingPath(null);
      setRowMenuPath(null);
      onWorkspaceRenamed?.(result);
    } catch (err) {
      if (mountedRef.current) {
        setRenameError(
          switcherCopy(t, isZh, "workspaceRenameError", {
            message: describeActionError(err),
          }),
        );
      }
    } finally {
      if (mountedRef.current) {
        setRenameBusy(false);
      }
    }
  };

  const handleRemoveConfirm = async (workspace: WorkspaceSummary): Promise<void> => {
    if (typeof onRemoveWorkspace === "function") {
      setRemoveBusy(true);
      setRemoveError(null);
      try {
        await onRemoveWorkspace(workspace);
        if (!mountedRef.current) {
          return;
        }
        closeMenu();
      } catch (err) {
        if (mountedRef.current) {
          setRemoveError(
            switcherCopy(t, isZh, "workspaceRemoveError", {
              message: describeActionError(err),
            }),
          );
        }
      } finally {
        if (mountedRef.current) {
          setRemoveBusy(false);
        }
      }
      return;
    }
    const unregister = rpc?.unregisterWorkspace;
    if (typeof unregister !== "function") {
      setRemoveError(
        switcherCopy(t, isZh, "workspaceRemoveError", {
          message: "Unavailable in this build",
        }),
      );
      return;
    }
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      const result = await unregister({
        workspacePath: workspace.workspacePath,
        workspaceId: workspace.workspaceId,
      });
      if (!mountedRef.current) {
        return;
      }
      closeMenu();
      onWorkspaceRemoved?.(result, workspace);
    } catch (err) {
      if (mountedRef.current) {
        setRemoveError(
          switcherCopy(t, isZh, "workspaceRemoveError", {
            message: describeActionError(err),
          }),
        );
      }
    } finally {
      if (mountedRef.current) {
        setRemoveBusy(false);
      }
    }
  };

  const canRegister =
    typeof rpc?.registerWorkspace === "function" ||
    typeof rpc?.pickFolder === "function" ||
    typeof rpc?.discoverOpenFolders === "function" ||
    typeof onWorkspaceRegistered === "function" ||
    typeof onOpenDiscoveredFolder === "function" ||
    (propDiscoveredFolders !== undefined && propDiscoveredFolders.length > 0);

  const canRenameOrRemove =
    typeof rpc?.renameWorkspace === "function" ||
    typeof rpc?.unregisterWorkspace === "function" ||
    typeof onRenameWorkspace === "function" ||
    typeof onRemoveWorkspace === "function";

  const reconnectLabel = (() => {
    if (typeof t === "function") {
      const translated = t("welcomeReconnectAction");
      if (
        typeof translated === "string" &&
        translated.length > 0 &&
        translated !== "welcomeReconnectAction"
      ) {
        return translated;
      }
    }
    return isZh ? "重新连接" : "Reconnect";
  })();

  const triggerLabel =
    activeWorkspace?.name ?? switcherCopy(t, isZh, "workspaceSwitcherEmpty");

  return (
    <div
      ref={containerRef}
      className={compact ? "ww-project-switcher ww-project-switcher-compact" : "ww-project-switcher"}
      data-project-switcher="true"
      data-switcher-compact={compact ? "true" : "false"}
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        className={
          compact
            ? "ww-project-switcher-trigger ww-project-switcher-trigger-compact"
            : "ww-project-switcher-trigger"
        }
        data-wikiweb-workspace-select="true"
        data-open={menuOpen ? "true" : "false"}
        aria-haspopup="listbox"
        aria-expanded={menuOpen}
        aria-label={boundaryText(t, "workspaceSelectLabel")}
        onClick={() => {
          if (menuOpen) {
            closeMenu();
          } else {
            openMenuAtActive();
          }
        }}
      >
        <span className="ww-project-switcher-trigger-copy">
          <span className="ww-project-switcher-name">{triggerLabel}</span>
          {activeConnectionIndicator.connected ? (
            <ChainLinkIcon title={activeConnectionIndicator.tooltip} />
          ) : null}
        </span>
        <span className="ww-project-switcher-caret" aria-hidden="true">
          <ControlChevron expanded={menuOpen} />
        </span>
      </button>

      {menuOpen ? (
        <div
          className={
            addingMode
              ? "ww-project-switcher-menu ww-project-switcher-menu-adding"
              : "ww-project-switcher-menu"
          }
          data-wikiweb-workspace-menu="true"
          data-switcher-view={addingMode ? "add-project" : "list"}
        >
          {addingMode ? (
            <div className="ww-project-switcher-add-panel" data-add-project-panel="true">
              <div className="ww-project-switcher-add-header">
                <span className="ww-project-switcher-add-title">
                  {switcherCopy(t, isZh, "workspaceAddProjectPanelTitle")}
                </span>
                {flatWorkspaces.length > 0 ? (
                  <button
                    type="button"
                    className="ww-project-switcher-back-btn"
                    data-switcher-action="add-project-back"
                    onClick={() => {
                      setAddingMode(false);
                      setAddError(null);
                    }}
                  >
                    {switcherCopy(t, isZh, "workspaceAddProjectBack")}
                  </button>
                ) : null}
              </div>

              {openWindowFolders.length > 0 ? (
                <div
                  className="ww-project-switcher-open-folders"
                  data-open-in-window="true"
                >
                  <div className="ww-project-switcher-section-label">
                    {switcherCopy(t, isZh, "workspaceFoundInEditorHeading")}
                  </div>
                  <div className="ww-project-switcher-folder-list">
                    {openWindowFolders.map((folder) => {
                      const isReady = folder.alreadyInitialized === true;
                      const hasBackup = !isReady && Boolean(folder.matchedBackupVaultSlug);
                      const subtitle = isReady
                        ? switcherCopy(t, isZh, "workspaceFolderExistingDocs")
                        : hasBackup
                          ? switcherCopy(t, isZh, "workspaceFolderBackupFound")
                          : switcherCopy(t, isZh, "workspaceFolderNotSetUp");
                      const actionLabel = isReady
                        ? switcherCopy(t, isZh, "workspaceOpenFolderOpen")
                        : hasBackup
                          ? reconnectLabel
                          : switcherCopy(t, isZh, "workspaceOpenFolderSetup");
                      return (
                        <div
                          key={folder.folderPath}
                          className="ww-project-switcher-open-folder-row"
                          data-open-folder-row={folder.folderPath}
                        >
                          <span className="ww-project-switcher-open-folder-info">
                            <span className="ww-project-switcher-open-folder-name">
                              {folder.displayName}
                            </span>
                            <span
                              className={
                                hasBackup
                                  ? "ww-project-switcher-open-folder-sub ww-project-switcher-open-folder-sub-backup"
                                  : "ww-project-switcher-open-folder-sub"
                              }
                              {...(hasBackup ? { "data-open-folder-backup-chip": "true" } : {})}
                            >
                              {subtitle}
                            </span>
                          </span>
                          <button
                            type="button"
                            className={
                              hasBackup
                                ? "ww-boundary-primary-btn ww-project-switcher-open-folder-btn"
                                : "ww-boundary-secondary-btn ww-project-switcher-open-folder-btn"
                            }
                            data-open-folder-action={folder.folderPath}
                            disabled={adding}
                            onClick={() => {
                              void handleOpenDiscovered(folder);
                            }}
                          >
                            {actionLabel}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {effectiveSupportsNativePicker ? (
                <div className="ww-project-switcher-add-footer">
                  <button
                    type="button"
                    className="ww-boundary-secondary-btn ww-project-switcher-choose-btn"
                    data-switcher-action="choose-another-folder"
                    disabled={adding || pickingFolder}
                    onClick={() => {
                      void handleChooseFolder();
                    }}
                  >
                    <svg
                      className="ww-project-switcher-choose-icon"
                      viewBox="0 0 16 16"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M2 4.5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
                    </svg>
                    {pickingFolder
                      ? switcherCopy(t, isZh, "workspaceChoosingFolder")
                      : switcherCopy(t, isZh, "workspaceChooseAnotherFolder")}
                  </button>
                </div>
              ) : (
                <div className="ww-project-switcher-add-form" data-add-project-form="true">
                  <input
                    className="ww-boundary-input"
                    type="text"
                    spellCheck={false}
                    autoComplete="off"
                    data-add-project-field="path"
                    aria-label={boundaryText(t, "workspaceAddProjectPathLabel")}
                    placeholder={boundaryText(t, "workspaceAddProjectPathPlaceholder")}
                    value={addPath}
                    onChange={(event) => {
                      setAddError(null);
                      setAddPath(event.currentTarget.value);
                    }}
                    onKeyDown={(event) => {
                      if (isImeComposingEvent(event)) {
                        return;
                      }
                      if (event.key === "Enter") {
                        event.preventDefault?.();
                        void registerFolderPath(addPath, addName);
                      }
                    }}
                  />
                  <input
                    className="ww-boundary-input"
                    type="text"
                    autoComplete="off"
                    data-add-project-field="name"
                    aria-label={boundaryText(t, "workspaceAddProjectNameLabel")}
                    placeholder={boundaryText(t, "workspaceAddProjectNamePlaceholder")}
                    value={addName}
                    onChange={(event) => setAddName(event.currentTarget.value)}
                  />
                  <div className="ww-boundary-actions">
                    <button
                      type="button"
                      className="ww-boundary-secondary-btn"
                      data-add-project-action="cancel"
                      onClick={() => {
                        setAddingMode(false);
                        setAddError(null);
                      }}
                    >
                      {boundaryText(t, "boundaryCancel")}
                    </button>
                    <button
                      type="button"
                      className="ww-boundary-primary-btn"
                      data-add-project-action="submit"
                      disabled={adding}
                      aria-busy={adding}
                      onClick={() => {
                        void registerFolderPath(addPath, addName);
                      }}
                    >
                      {adding
                        ? boundaryText(t, "workspaceAddProjectAdding")
                        : boundaryText(t, "workspaceAddProjectSubmit")}
                    </button>
                  </div>
                </div>
              )}

              {addError !== null ? (
                <p className="ww-boundary-error" role="alert" data-add-project-error="true">
                  {addError}
                </p>
              ) : null}
            </div>
          ) : (
            <>
              {flatWorkspaces.length > 0 ? (
                <div
                  className="ww-project-switcher-listbox"
                  role="listbox"
                  aria-label={boundaryText(t, "workspaceSelectLabel")}
                  data-wikiweb-workspace-listbox="true"
                >
                  {flatWorkspaces.map((workspace, flatIndex) => {
                    const isSelected = workspace.workspacePath === activeWorkspacePath;
                    const isHighlighted = flatIndex === highlightedIndex;
                    const isRowMenuOpen = rowMenuPath === workspace.workspacePath;
                    const isHovered = hoveredRowPath === workspace.workspacePath;
                    const isFocused = focusedRowPath === workspace.workspacePath;
                    const isRenaming = renamingPath === workspace.workspacePath;
                    const isConfirmingRemove = confirmRemovePath === workspace.workspacePath;
                    const showMoreOnActive = isHovered || isFocused || isRowMenuOpen;
                    const connIndicator = describeWorkspaceConnectionIndicator(
                      workspace,
                      flatWorkspaces,
                      t,
                    );

                    if (isRenaming) {
                      return (
                        <div
                          key={workspace.workspacePath}
                          className="ww-project-switcher-rename-row"
                          data-workspace-row={workspace.workspacePath}
                          data-switcher-rename-row={workspace.workspacePath}
                        >
                          <input
                            className="ww-boundary-input ww-project-switcher-rename-input"
                            type="text"
                            autoComplete="off"
                            data-switcher-rename-input={workspace.workspacePath}
                            aria-label={switcherCopy(t, isZh, "workspaceRenameLabel")}
                            value={renameValue}
                            disabled={renameBusy}
                            onChange={(event) => {
                              setRenameError(null);
                              setRenameValue(event.currentTarget.value);
                            }}
                            onKeyDown={(event) => {
                              if (isImeComposingEvent(event)) {
                                return;
                              }
                              if (event.key === "Enter") {
                                event.preventDefault?.();
                                void handleRenameSubmit(workspace);
                              } else if (event.key === "Escape") {
                                event.preventDefault?.();
                                setRenamingPath(null);
                                setRenameError(null);
                              }
                            }}
                          />
                          <div className="ww-project-switcher-inline-actions">
                            <button
                              type="button"
                              className="ww-boundary-secondary-btn"
                              data-switcher-rename-cancel={workspace.workspacePath}
                              disabled={renameBusy}
                              onClick={() => {
                                setRenamingPath(null);
                                setRenameError(null);
                              }}
                            >
                              {boundaryText(t, "boundaryCancel")}
                            </button>
                            <button
                              type="button"
                              className="ww-boundary-primary-btn"
                              data-switcher-rename-save={workspace.workspacePath}
                              disabled={renameBusy}
                              onClick={() => {
                                void handleRenameSubmit(workspace);
                              }}
                            >
                              {switcherCopy(t, isZh, "workspaceRenameSave")}
                            </button>
                          </div>
                          {renameError !== null ? (
                            <p className="ww-boundary-error" role="alert" data-switcher-rename-error="true">
                              {renameError}
                            </p>
                          ) : null}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={workspace.workspacePath}
                        className="ww-project-switcher-row-wrap"
                        data-workspace-row={workspace.workspacePath}
                        data-active={isSelected ? "true" : "false"}
                        data-row-menu-open={isRowMenuOpen ? "true" : "false"}
                        data-hovered={isHovered ? "true" : "false"}
                        onMouseEnter={() => {
                          setHoveredRowPath(workspace.workspacePath);
                          setHighlightedIndex(flatIndex);
                        }}
                        onMouseLeave={() => {
                          setHoveredRowPath((prev) =>
                            prev === workspace.workspacePath ? null : prev,
                          );
                        }}
                        onFocus={() => setFocusedRowPath(workspace.workspacePath)}
                        onBlur={() => {
                          setFocusedRowPath((prev) =>
                            prev === workspace.workspacePath ? null : prev,
                          );
                        }}
                      >
                        <div className="ww-project-switcher-row">
                          <button
                            type="button"
                            role="option"
                            className="ww-project-switcher-option"
                            aria-selected={isSelected}
                            data-workspace-option={workspace.workspacePath}
                            data-active={isSelected ? "true" : "false"}
                            data-highlighted={isHighlighted ? "true" : "false"}
                            onClick={() => selectWorkspaceAndClose(workspace.workspacePath)}
                          >
                            <span className="ww-project-switcher-option-main">
                              <span className="ww-project-switcher-option-name">{workspace.name}</span>
                              {connIndicator.connected ? (
                                <ChainLinkIcon title={connIndicator.tooltip} />
                              ) : null}
                            </span>
                          </button>

                          <span
                            className="ww-project-switcher-row-trailing"
                            data-switcher-row-trailing="true"
                            data-active={isSelected ? "true" : "false"}
                          >
                            {isSelected && !showMoreOnActive ? (
                              <span
                                className="ww-project-switcher-check"
                                data-switcher-row-check="true"
                                aria-hidden="true"
                              >
                                ✓
                              </span>
                            ) : null}
                            {canRenameOrRemove ? (
                              <button
                                type="button"
                                className={
                                  isSelected && !showMoreOnActive
                                    ? "ww-project-switcher-more-btn ww-project-switcher-more-btn-sr"
                                    : "ww-project-switcher-more-btn"
                                }
                                data-switcher-row-menu-btn={workspace.workspacePath}
                                aria-haspopup="menu"
                                aria-expanded={isRowMenuOpen}
                                aria-label={switcherCopy(t, isZh, "workspaceRowActionsLabel", {
                                  name: workspace.name,
                                })}
                                onClick={(event) => {
                                  event.stopPropagation?.();
                                  setConfirmRemovePath(null);
                                  setRemoveError(null);
                                  setRowMenuPath((prev) =>
                                    prev === workspace.workspacePath ? null : workspace.workspacePath,
                                  );
                                }}
                              >
                                ···
                              </button>
                            ) : null}
                          </span>
                        </div>

                        {isRowMenuOpen ? (
                          <div
                            className="ww-project-switcher-row-menu"
                            role="menu"
                            data-switcher-row-menu={workspace.workspacePath}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              className="ww-project-switcher-row-menu-item"
                              data-switcher-row-action="rename"
                              data-workspace-path={workspace.workspacePath}
                              onClick={() => {
                                setRowMenuPath(null);
                                setConfirmRemovePath(null);
                                setRenameError(null);
                                setRenameValue(workspace.name);
                                setRenamingPath(workspace.workspacePath);
                              }}
                            >
                              {switcherCopy(t, isZh, "workspaceRenameAction")}
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="ww-project-switcher-row-menu-item ww-project-switcher-row-menu-danger"
                              data-switcher-row-action="remove"
                              data-workspace-path={workspace.workspacePath}
                              onClick={() => {
                                setRowMenuPath(null);
                                setRemoveError(null);
                                setConfirmRemovePath(workspace.workspacePath);
                              }}
                            >
                              {switcherCopy(t, isZh, "workspaceRemoveAction")}
                            </button>
                          </div>
                        ) : null}

                        {isConfirmingRemove ? (
                          <div
                            className="ww-project-switcher-remove-confirm"
                            data-switcher-remove-confirm={workspace.workspacePath}
                          >
                            <p className="ww-project-switcher-remove-title">
                              {switcherCopy(t, isZh, "workspaceRemoveConfirmTitle", {
                                name: workspace.name,
                              })}
                            </p>
                            <p className="ww-project-switcher-remove-body">
                              {switcherCopy(t, isZh, "workspaceRemoveConfirmBody")}
                            </p>
                            {removeError !== null ? (
                              <p
                                className="ww-boundary-error"
                                role="alert"
                                data-switcher-remove-error="true"
                              >
                                {removeError}
                              </p>
                            ) : null}
                            <div className="ww-project-switcher-inline-actions">
                              <button
                                type="button"
                                className="ww-boundary-secondary-btn"
                                data-switcher-remove-cancel={workspace.workspacePath}
                                disabled={removeBusy}
                                onClick={() => {
                                  setConfirmRemovePath(null);
                                  setRemoveError(null);
                                }}
                              >
                                {boundaryText(t, "boundaryCancel")}
                              </button>
                              <button
                                type="button"
                                className="ww-boundary-primary-btn"
                                data-switcher-remove-confirm-btn={workspace.workspacePath}
                                disabled={removeBusy}
                                onClick={() => {
                                  void handleRemoveConfirm(workspace);
                                }}
                              >
                                {switcherCopy(t, isZh, "workspaceRemoveConfirmButton")}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {canRegister ? (
                <div className="ww-project-switcher-footer">
                  <button
                    type="button"
                    className="ww-project-switcher-add-btn ww-project-switcher-add-row"
                    data-switcher-action="add-project"
                    data-workspace-add-trigger="true"
                    disabled={adding || pickingFolder}
                    onClick={() => {
                      setAddError(null);
                      if (openWindowFolders.length > 0) {
                        setAddingMode(true);
                        return;
                      }
                      if (effectiveSupportsNativePicker) {
                        void handleChooseFolder();
                        return;
                      }
                      setAddingMode(true);
                    }}
                  >
                    {pickingFolder
                      ? switcherCopy(t, isZh, "workspaceChoosingFolder")
                      : switcherCopy(t, isZh, "workspaceAddProjectMenu")}
                  </button>
                  {addError !== null ? (
                    <p className="ww-boundary-error" role="alert" data-add-project-error="true">
                      {addError}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
