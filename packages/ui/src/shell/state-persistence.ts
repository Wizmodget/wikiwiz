/**
 * HMR-Safe `sessionStorage` Persistence for WikiWiz Shell Navigation State
 *
 * Every reader/writer accepts an optional `storageKey` so a host can namespace persisted shell state
 * (`WikiWebShellHostAdapter.storageKeyPrefix`, `D013`) — two Code-OSS Webview instances in different
 * workspaces must not overwrite each other's navigation state.
 * (`arch-dsh-plugin-contracts` §5.2, `D005`, `WOS-31`, `WOS-40`, `D009`, `D010`).
 *
 * Sprint 3 (`P-WOS-28`) adds the drag-resizable spine width (`[220, 420]` px), plus the cold-start
 * `Home` (`primer`) default. Sprint 6 (`D009` / `WOS-60`) replaces the inverted
 * `collapsedTopicIds` list with `expandedChapterIds` / `expandedTopicIds`. Sprint 7 (`D010` /
 * `WOS-65`) opens the `"why-we-build"` orientation chapter by default
 * (`SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS`) while every other chapter and every nested topic folder
 * still start closed, so large vaults stay compact on a returning reader's boot.
 */

import {
  isScopeSelector,
  type ScopeSelector,
  WIKIWEB_SCOPE_MODES,
  type WikiWebScopeMode,
} from "../contracts.js";
import {
  clampSpineWidthPx,
  DEFAULT_EXPANDED_TOPIC_IDS,
  isWikiWebViewId,
  isWikiWizCanvasMode,
  isWikiWizSpineTarget,
  normalizeExpandedIds,
  PRIMER_SPINE_TARGET,
  SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS,
  WIKIWIZ_SPINE_WIDTH_BOUNDS,
  type WikiWebPersistedShellState,
  type WikiWizCanvasMode,
  type WikiWizSpineTarget,
} from "../contracts.js";

export const WIKIWEB_SHELL_STORAGE_KEY = "wikiwiz.shell.state.v1" as const;

/**
 * Sprint 7 (`D010`, `WOS-67`): bumps when the default-open spine chapter rule changes so a live
 * browser tab carrying an unmigrated Sprint 6 `expandedChapterIds: []` `sessionStorage` entry
 * opens `"why-we-build"` once on reload while preserving any explicit Sprint 7 collapse (`[]`).
 */
export const SPRINT7_SPINE_DEFAULTS_VERSION = 2 as const;

export const CATCHUP_SPINE_TARGET: WikiWizSpineTarget = { kind: "catchup" } as const;

/**
 * Cold-start default (`P-WOS-28` / `WOS-40` / `D009`): a newcomer lands on the narrative **Home**,
 * not a feed.
 *
 * `WikiWebShell` only auto-selects `catchup` on a *fresh boot* when `unreadCatchUpCount > 0`
 * (`resolveColdStartSpineTarget`), so an empty catch-up feed never blocks orientation.
 */
export const DEFAULT_SHELL_STATE: WikiWebPersistedShellState = {
  activeView: "overview",
  scopeMode: "unified-wizos",
  selectedNodeId: null,
  selectedProposalId: null,
  focalNodeId: null,
  lensScopes: [],
  agentInspectorOpen: false,
  canvasMode: "read",
  spineTarget: PRIMER_SPINE_TARGET,
  catchUpReadAtIso: null,
  spineWidthPx: WIKIWIZ_SPINE_WIDTH_BOUNDS.default,
  expandedChapterIds: SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS,
  expandedTopicIds: DEFAULT_EXPANDED_TOPIC_IDS,
};

/**
 * Safely reads `globalThis.sessionStorage` without throwing inside strictly sandboxed opaque-origin
 * iframes (`sandbox="allow-scripts"` without `allow-same-origin`, e.g. SEP-1865 MCP Apps in
 * Antigravity, Claude Desktop, and Codex App where accessing the `sessionStorage` getter itself
 * throws `DOMException (SecurityError)` before entering a caller's `try/catch`).
 */
function getDefaultSessionStorage(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Whether `sessionStorage` already carries an explicit `spineTarget`.
 *
 * Used to distinguish a genuine **fresh boot** (where `unreadCatchUpCount > 0` may auto-select
 * `catchup`) from a returning session that deliberately parked on `primer` or a `doc`.
 */
export function hasPersistedSpineTarget(
  storage?: Pick<Storage, "getItem"> | undefined,
  storageKey: string = WIKIWEB_SHELL_STORAGE_KEY,
): boolean {
  const targetStorage = storage ?? getDefaultSessionStorage();
  if (!targetStorage || typeof targetStorage.getItem !== "function") {
    return false;
  }
  try {
    const raw = targetStorage.getItem(storageKey);
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return false;
    }
    return isWikiWizSpineTarget(parsed.spineTarget);
  } catch {
    return false;
  }
}

/**
 * Cold-start routing rule (`P-WOS-28` / `WOS-40`).
 *
 * Defaults to `primer` whenever the visitor has no persisted target or nothing is unread;
 * auto-selects `catchup` on a fresh boot only when `unreadCatchUpCount > 0`.
 */
export function resolveColdStartSpineTarget(options: {
  readonly hasPersistedTarget: boolean;
  readonly unreadCatchUpCount: number;
}): WikiWizSpineTarget {
  const unread = Number.isFinite(options.unreadCatchUpCount)
    ? Math.max(0, Math.trunc(options.unreadCatchUpCount))
    : 0;
  if (!options.hasPersistedTarget && unread > 0) {
    return CATCHUP_SPINE_TARGET;
  }
  return PRIMER_SPINE_TARGET;
}

function isScopeMode(value: unknown): value is WikiWebScopeMode {
  return typeof value === "string" && (WIKIWEB_SCOPE_MODES as readonly string[]).includes(value);
}

function normalizeSpineTarget(value: unknown): WikiWizSpineTarget | null {
  if (!isWikiWizSpineTarget(value)) {
    return null;
  }
  if (value.kind === "primer") {
    return { kind: "primer" };
  }
  if (value.kind === "catchup") {
    return CATCHUP_SPINE_TARGET;
  }
  return {
    kind: "doc",
    nodeId: value.nodeId.trim(),
  };
}

/**
 * Reconciles Sprint 2 `canvasMode` + `spineTarget` with legacy `activeView` / `selectedNodeId`
 * overrides so both new two-mode callers and backwards-compatible test fixtures behave identically.
 */
export function resolveInitialShellState(
  persisted: WikiWebPersistedShellState,
  override?: Partial<WikiWebPersistedShellState>,
): WikiWebPersistedShellState {
  if (!override) {
    return persisted;
  }

  const mergedSelectedNodeId =
    override.selectedNodeId !== undefined ? override.selectedNodeId : persisted.selectedNodeId;
  const mergedFocalNodeId =
    override.focalNodeId !== undefined ? override.focalNodeId : persisted.focalNodeId;

  let canvasMode: WikiWizCanvasMode = persisted.canvasMode ?? "read";
  if (override.canvasMode !== undefined && isWikiWizCanvasMode(override.canvasMode)) {
    canvasMode = override.canvasMode;
  } else if (override.activeView === "lineage") {
    canvasMode = "flow";
  } else if (
    override.activeView === "overview" ||
    override.activeView === "atlas" ||
    override.activeView === "inbox"
  ) {
    canvasMode = "read";
  }

  let spineTarget: WikiWizSpineTarget = persisted.spineTarget ?? PRIMER_SPINE_TARGET;
  const explicitTarget = normalizeSpineTarget(override.spineTarget);
  if (explicitTarget) {
    spineTarget = explicitTarget;
  } else if (override.activeView === "atlas" && mergedSelectedNodeId) {
    spineTarget = { kind: "doc", nodeId: mergedSelectedNodeId };
  }

  const activeView =
    override.activeView ??
    (canvasMode === "flow"
      ? "lineage"
      : spineTarget.kind === "doc"
        ? "atlas"
        : "overview");

  const agentInspectorOpen =
    override.agentInspectorOpen !== undefined
      ? override.agentInspectorOpen
      : override.activeView === "lens"
        ? true
        : (persisted.agentInspectorOpen ?? false);

  const scopeMode =
    override.scopeMode === "workspace"
      ? "unified-wizos"
      : override.scopeMode !== undefined && isScopeMode(override.scopeMode)
        ? override.scopeMode
        : persisted.scopeMode === "workspace"
          ? "unified-wizos"
          : persisted.scopeMode;

  const workspacePath =
    "workspacePath" in override ? override.workspacePath : persisted.workspacePath;

  const selectedNodeId =
    spineTarget.kind === "doc" && mergedSelectedNodeId === null
      ? spineTarget.nodeId
      : mergedSelectedNodeId;

  const selectedProposalId =
    override.selectedProposalId !== undefined
      ? override.selectedProposalId
      : persisted.selectedProposalId;

  const lensScopes =
    override.lensScopes !== undefined ? [...override.lensScopes] : [...persisted.lensScopes];

  const catchUpReadAtIso =
    override.catchUpReadAtIso !== undefined
      ? override.catchUpReadAtIso
      : (persisted.catchUpReadAtIso ?? null);

  const spineWidthPx = clampSpineWidthPx(
    override.spineWidthPx !== undefined ? override.spineWidthPx : persisted.spineWidthPx,
  );

  const expandedChapterIds = normalizeExpandedIds(
    override.expandedChapterIds !== undefined
      ? override.expandedChapterIds
      : persisted.expandedChapterIds,
  );

  const expandedTopicIds = normalizeExpandedIds(
    override.expandedTopicIds !== undefined
      ? override.expandedTopicIds
      : persisted.expandedTopicIds,
  );

  const activeSiloId =
    typeof override.activeSiloId === "string" && override.activeSiloId.trim().length > 0
      ? override.activeSiloId.trim()
      : typeof persisted.activeSiloId === "string" && persisted.activeSiloId.trim().length > 0
        ? persisted.activeSiloId.trim()
        : undefined;

  return {
    activeView,
    scopeMode,
    ...(workspacePath !== undefined ? { workspacePath } : {}),
    ...(activeSiloId !== undefined ? { activeSiloId } : {}),
    selectedNodeId,
    selectedProposalId,
    focalNodeId: mergedFocalNodeId,
    lensScopes,
    agentInspectorOpen,
    canvasMode,
    spineTarget,
    catchUpReadAtIso,
    spineWidthPx,
    expandedChapterIds,
    expandedTopicIds,
  };
}

export function readPersistedShellState(
  storage?: Pick<Storage, "getItem"> | undefined,
  storageKey: string = WIKIWEB_SHELL_STORAGE_KEY,
): WikiWebPersistedShellState {
  const targetStorage = storage ?? getDefaultSessionStorage();
  if (!targetStorage || typeof targetStorage.getItem !== "function") {
    return DEFAULT_SHELL_STATE;
  }
  try {
    const raw = targetStorage.getItem(storageKey);
    if (!raw) {
      return DEFAULT_SHELL_STATE;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return DEFAULT_SHELL_STATE;
    }
    const activeView =
      typeof parsed.activeView === "string" && isWikiWebViewId(parsed.activeView)
        ? parsed.activeView
        : DEFAULT_SHELL_STATE.activeView;
    const scopeMode =
      parsed.scopeMode === "workspace"
        ? "unified-wizos"
        : isScopeMode(parsed.scopeMode)
          ? parsed.scopeMode
          : DEFAULT_SHELL_STATE.scopeMode;
    const workspacePath =
      typeof parsed.workspacePath === "string" && parsed.workspacePath.length > 0
        ? parsed.workspacePath
        : undefined;
    const selectedNodeId =
      typeof parsed.selectedNodeId === "string" && parsed.selectedNodeId.trim().length > 0
        ? parsed.selectedNodeId
        : null;
    const selectedProposalId =
      typeof parsed.selectedProposalId === "string" && parsed.selectedProposalId.trim().length > 0
        ? parsed.selectedProposalId
        : null;
    const focalNodeId =
      typeof parsed.focalNodeId === "string" && parsed.focalNodeId.trim().length > 0
        ? parsed.focalNodeId
        : null;
    const lensScopes: ScopeSelector[] = Array.isArray(parsed.lensScopes)
      ? parsed.lensScopes.filter(
          (item): item is ScopeSelector => typeof item === "string" && isScopeSelector(item),
        )
      : [];
    const agentInspectorOpen = parsed.agentInspectorOpen === true || activeView === "lens";

    const canvasMode: WikiWizCanvasMode =
      typeof parsed.canvasMode === "string" && isWikiWizCanvasMode(parsed.canvasMode)
        ? parsed.canvasMode
        : activeView === "lineage"
          ? "flow"
          : "read";

    const parsedSpineTarget = normalizeSpineTarget(parsed.spineTarget);
    const spineTarget: WikiWizSpineTarget =
      parsedSpineTarget ??
      (activeView === "atlas" && selectedNodeId !== null
        ? { kind: "doc", nodeId: selectedNodeId }
        : PRIMER_SPINE_TARGET);

    const catchUpReadAtIso =
      typeof parsed.catchUpReadAtIso === "string" && parsed.catchUpReadAtIso.trim().length > 0
        ? parsed.catchUpReadAtIso
        : null;

    const spineWidthPx = clampSpineWidthPx(
      typeof parsed.spineWidthPx === "number" ? parsed.spineWidthPx : undefined,
    );

    const hasExplicitChapterArray = Array.isArray(parsed.expandedChapterIds);
    const parsedExpandedChapters = hasExplicitChapterArray
      ? (parsed.expandedChapterIds as unknown[]).filter(
          (id): id is string => typeof id === "string",
        )
      : undefined;
    const isSprint7Migrated = parsed.spineDefaultsVersion === SPRINT7_SPINE_DEFAULTS_VERSION;
    const expandedChapterIds = !hasExplicitChapterArray
      ? SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS
      : parsedExpandedChapters && parsedExpandedChapters.length === 0 && !isSprint7Migrated
        ? SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS
        : normalizeExpandedIds(parsedExpandedChapters);
    const expandedTopicIds = normalizeExpandedIds(
      Array.isArray(parsed.expandedTopicIds)
        ? parsed.expandedTopicIds.filter((id): id is string => typeof id === "string")
        : undefined,
    );

    const activeSiloId =
      typeof parsed.activeSiloId === "string" && parsed.activeSiloId.trim().length > 0
        ? parsed.activeSiloId.trim()
        : undefined;

    return {
      activeView,
      scopeMode,
      ...(workspacePath !== undefined ? { workspacePath } : {}),
      ...(activeSiloId !== undefined ? { activeSiloId } : {}),
      selectedNodeId:
        spineTarget.kind === "doc" && selectedNodeId === null
          ? spineTarget.nodeId
          : selectedNodeId,
      selectedProposalId,
      focalNodeId,
      lensScopes,
      agentInspectorOpen,
      canvasMode,
      spineTarget,
      catchUpReadAtIso,
      spineWidthPx,
      expandedChapterIds,
      expandedTopicIds,
    };
  } catch {
    return DEFAULT_SHELL_STATE;
  }
}

export function writePersistedShellState(
  state: WikiWebPersistedShellState,
  storage?: Pick<Storage, "setItem"> | undefined,
  storageKey: string = WIKIWEB_SHELL_STORAGE_KEY,
): void {
  const targetStorage = storage ?? getDefaultSessionStorage();
  if (!targetStorage || typeof targetStorage.setItem !== "function") {
    return;
  }
  try {
    targetStorage.setItem(
      storageKey,
      JSON.stringify({
        ...state,
        spineDefaultsVersion: SPRINT7_SPINE_DEFAULTS_VERSION,
      }),
    );
  } catch {
    // Ignore private-mode / quota errors without disrupting rendering.
  }
}

/**
 * Resets any persisted document target in `sessionStorage` back to `Home` (`primer`) while
 * preserving layout preferences (`spineWidthPx`, expanded folders, `catchUpReadAtIso`) so a
 * document render failure can never trap returning sessions in a blank-screen crash loop.
 */
export function resetPersistedSpineTargetToHome(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined,
  storageKey: string = WIKIWEB_SHELL_STORAGE_KEY,
): WikiWebPersistedShellState {
  const targetStorage = storage ?? getDefaultSessionStorage();
  const current = readPersistedShellState(targetStorage, storageKey);
  const recovered: WikiWebPersistedShellState = {
    ...current,
    canvasMode: "read",
    spineTarget: PRIMER_SPINE_TARGET,
    activeView: "overview",
    selectedNodeId: null,
    selectedProposalId: null,
    focalNodeId: null,
    agentInspectorOpen: false,
  };
  writePersistedShellState(recovered, targetStorage, storageKey);
  return recovered;
}
