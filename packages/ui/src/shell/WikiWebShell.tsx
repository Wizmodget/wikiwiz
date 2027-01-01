/**
 * Top-Level Full-Viewport Reconciled Two-Mode WikiWiz Shell (`D004`, `D005`, `D006`, `WOS-31`, `WOS-40`).
 *
 * Mounted into DSH's `main` keyed slot (`key: "wikiwiz"`), composing Sprint 2's five surfaces
 * into **One Calm Place**:
 * 1. Left quiet Dark-Cockpit Chapter Spine (`WikiWizSpine`, `WOS-26` / `WOS-37` / `WOS-60`),
 *    drag-resizable in `[220, 420]` px with every chapter and nested topic folder started closed
 *    behind a `▸` / `▾` caret and a quiet item count (`D009`), `Home` above `Catch up`, and no
 *    inline `Filter documents` input. Collapsible on `< 768px` narrow viewports while respecting
 *    `--dsh-frame-top-clearance`, `--dsh-frame-leading-clearance`, and `data-window-drag`.
 * 2. Minimal Top Stage Bar (`Home`, `Catch up`, or `<Chapter> / <Document title>` breadcrumb,
 *    2-stop `Read | System flow` segmented control, workspace switcher shown only when more than
 *    one vault or inherited nodes exist — zero manual `Refresh`, zero 4-tab strip, no
 *    `Back to chat` button).
 * 3. `Read` mode hosting the governed narrative `HomeView` (`WOS-59`: `wiki/home.md` with direct
 *    WYSIWYG editing, inline proposal slots, and 1-click `home.bootstrap`), chronological
 *    `CatchUpView` (`WOS-26`), or Tactile `AtlasView` (`WOS-27`) wired with
 *    `InlineDocumentProposals` (`WOS-28` / `WOS-39`) for in-place `⌘↵` diff certification.
 * 4. `System flow` mode hosting the interactive 4-column Bezier `LineageView` (`WOS-29`).
 * 5. Floating `/` + `Mod+Shift+K` Dual-Mode Cited Answer `CmdkPalette` (`WOS-30` / `WOS-40`).
 *    The `Agent view` slide-over drawer is retired (`D009`): search and cited answers cover it.
 *
 * Editorial handoffs (`WOS-40` / `WOS-49`): inline proposal edit slots render the `WOS-38`
 * `<WysiwygBodyEditor />`, section-anchored hunks reach `AtlasReaderPane` through
 * `renderInlineProposals(node, sectionAnchorId)`, and `Edit against current doc` on a `stale-base`
 * draft opens `AtlasEditorPane` against the **current** canonical Markdown plus the draft's
 * plain-English summary note (`D007`, `WOS-47`) so authors never edit an outdated base snapshot.
 * The retired `Blind spots` -> `Draft spec` shell routes are intentionally absent (`WOS-48`).
 */

import {
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { WikiWebShellHostAdapter, WikiWizTranslateFn } from "../contracts.js";
import {
  type AiChatHandoffPayload,
  type AiGlobalSettings,
  type AiHandoffActionParams,
  type AiHandoffActionResult,
  type AppCheckUpdateResult,
  type ApprovalCategory,
  type ApprovalsGetSettingsResult,
  type ChangesAskNextTimeResult,
  type ChangesUndoResult,
  type DiscoveredOpenFolder,
  HOME_NODE_ID,
  HOME_RELATIVE_PATH,
  type HomeBootstrapResult,
  type InboxProposalItem,
  type NodeCatalogItem,
  type NodeGetParams,
  type OnboardingRunResult,
  type RecentChangeReceipt,
  type StorageGetStatusResult,
  type TelemetryCatchUpResult,
  TWO_TIER_UNDO_QUIET_WINDOW_MS,
  UPDATE_APPLY_RPC_TIMEOUT_MS,
  type UpdateApplyResult,
  type WikiNode,
  type WikiWizCollectionSummary,
  type WikiWizSettingsTabId,
  type WikiWizSiloSummary,
  type WorkspaceConfigurePlanningResult,
  type WorkspaceConnectionEdge,
  type WorkspaceRegisterResult,
  type WorkspaceRenameResult,
  type WorkspaceStatusResult,
  type WorkspaceSummary,
  type WorkspaceUnregisterResult,
} from "../contracts.js";
import {
  clampSpineWidthPx,
  type CmdkPaletteMode,
  type InlineProposalMutationEvent,
  normalizeExpandedIds,
  PRIMER_SPINE_TARGET,
  SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS,
  type StaleProposalRebaseHandoff,
  type WikiWebActiveScope,
  type WikiWebNavigationActions,
  type WikiWebPersistedShellState,
  type WikiWizCanvasMode,
  type WikiWizDraftSeed,
  type WikiWizRpcClient,
  WikiWizRpcClientError,
  type WikiWizSpineTarget,
  type WysiwygDraftMarkdownEditorSlotProps,
  toggleExpandedId,
  WIKIWIZ_SPINE_WIDTH_BOUNDS,
} from "../contracts.js";
import { WorkspaceSwitcherControls } from "../design-system/boundary-controls.js";
import { SettingsModal } from "../design-system/settings-modal.js";
import { HelpMenuButton, HelpMenuPopover } from "../design-system/help-menu.js";
import { UpdateBanner, type UpdateLifecyclePhase } from "../design-system/update-banner.js";
import {
  describeWorkspaceConnectionIndicator,
  resolveActiveSiloId,
} from "../design-system/workspace-boundary.js";
import {
  buildNodeTitleIndex,
  resolveNodeTitle,
  spineChapterForNode,
  spineChapterForNodeType,
  type WikiWizSpineChapterId,
} from "../design-system/human-labels.js";
import { AtlasEditorPane } from "../views/atlas/editor.js";
import { AtlasView } from "../views/atlas/index.js";
import { mountAtlasStyles } from "../views/atlas/styles.js";
import {
  buildPendingTargetNodeSet,
  callMetabolismRunNow,
  callTelemetryCatchUp,
  countActionableProposals,
  resolveProposalDisplayTitle,
  sanitizeChromeText,
} from "../views/catchup/model.js";
import { WikiWizSpine } from "../views/catchup/spine.js";
import { CmdkPalette } from "../views/cmdk/index.js";
import {
  InboxView,
  INLINE_QUICK_DISMISS_REASON,
  InlineDocumentProposals,
  RecentChangesView,
  WIKIWEB_INBOX_REVIEWER,
  type InboxCombineMode,
  type InboxCombineOutcome,
  type InboxProposalGroup,
} from "../views/inbox/index.js";
import { mountInboxStyles } from "../views/inbox/styles.js";
import { buildKeepBothFallbackMarkdown } from "../views/inbox/readable.js";
import { LineageView } from "../views/lineage/index.js";
import { HomeView } from "../views/primer/index.js";
import {
  parseMarkdownBlocks,
  parseMarkdownToDocumentModel,
  serializeBlocksToMarkdown,
  serializeDocumentModelToMarkdown,
  WysiwygBodyEditor,
} from "../views/wysiwyg/index.js";
import { enMessages, zhMessages } from "./locales.js";
import { WikiWizErrorBoundary } from "./error-boundary.js";
import { isEditableShortcutTarget, subscribeSearchOpenRequest } from "./keyboard.js";
import { useWikiWebCompactViewport } from "./viewport.js";
import {
  ConnectedProjectsChip,
  SettingsTriggerButton,
  type ShellUndoToastAction,
  type ShellUndoToastState,
  SyncPausedPill,
  UndoToastBar,
} from "./wiki-sync-controls.js";
import { countConnectedPeerProjects, isSyncPausedVisible } from "./wiki-sync.js";
import {
  CATCHUP_SPINE_TARGET,
  hasPersistedSpineTarget,
  readPersistedShellState,
  resetPersistedSpineTargetToHome,
  WIKIWEB_SHELL_STORAGE_KEY,
  resolveColdStartSpineTarget,
  resolveInitialShellState,
  writePersistedShellState,
} from "./state-persistence.js";

/**
 * Host-neutral props for the shared `WikiWebShell` (`D013`).
 *
 * `@wikiwiz/ui` must render identically in DSH Web/Electron, Code-OSS Webviews, MCP Apps frames,
 * and plain browsers. Every host capability is therefore *optional* and expressed through
 * `WikiWebShellHostAdapter`: locale, translator, viewport measurement, colour scheme, frame
 * clearance, external-link handling, and storage namespace all degrade to local state or browser
 * defaults (`navigator.language`) when no adapter is supplied.
 *
 * `t` / `useLocale` remain first-class because DSH's `main` slot injects them directly
 * (`wikiwiz-dsh-plugin`, `WOS-89`); they are simply no longer *required*.
 */
export interface WikiWebShellProps {
  readonly rpcClient: WikiWizRpcClient;
  /** Optional host environment hooks (`D013`); omitted in standalone/browser mounts. */
  readonly host?: WikiWebShellHostAdapter;
  /** Optional host translator override (DSH `main` slot `t`). */
  readonly t?: WikiWizTranslateFn;
  /** Optional host locale hook (DSH `main` slot `useLocale`). */
  readonly useLocale?: <T>(selector: (snapshot: { readonly active: string }) => T) => T;
  readonly initialState?: Partial<WikiWebPersistedShellState>;
  readonly initialStatus?: WorkspaceStatusResult | null;
  readonly initialCatalog?: readonly NodeCatalogItem[];
  readonly initialCatchUp?: TelemetryCatchUpResult | null;
  /**
   * Imperative navigation request from the host (Code-OSS `ww:focus-target`, MCP Apps frame
   * messages, `mountStandaloneWikiWeb(...).focusTarget`). Applying is keyed off `nonce`, so sending
   * the same target twice still re-navigates.
   */
  readonly focusRequest?: WikiWebShellFocusRequest;
}

/**
 * One-shot imperative navigation request (`D013`, `WOS-88` / `WOS-91`).
 *
 * Harnesses cannot reach into `WikiWebShell`'s local state, so focus intents travel as a props
 * value carrying a monotonic `nonce`; the shell applies it in an effect and ignores repeats.
 */
export interface WikiWebShellFocusRequest {
  readonly target: WikiWizSpineTarget;
  readonly canvasMode?: WikiWizCanvasMode;
  readonly nonce: number;
}

interface CmdkOverlayState {
  readonly open: boolean;
  readonly initialQuery?: string;
  readonly initialMode?: CmdkPaletteMode;
}

const CLOSED_CMDK_STATE: CmdkOverlayState = { open: false };

/**
 * Active `Edit against current doc` rebase stage (`D007`, `WOS-47` / `WOS-49`).
 *
 * `existing` is always the **current** canonical node read back from `refs/heads/main`, never the
 * outdated draft's `proposedMarkdown`, so an author cannot re-certify a stale base snapshot.
 */
interface RebaseEditorHandoff extends StaleProposalRebaseHandoff {
  readonly keepBothMarkdown?: string | null;
  readonly expectedHeadSha256?: string | null;
}

interface RebaseEditorSession {
  readonly existing: WikiNode;
  readonly handoff: RebaseEditorHandoff;
  readonly initialCombinedMarkdown: string;
}

/**
 * `Home` WYSIWYG handoff (`D009`, `WOS-59` / `WOS-60`).
 *
 * `edit` opens `AtlasEditorPane` against canonical `wiki/home.md`; `bootstrap` opens it pre-seeded
 * with the `home.bootstrap` draft Markdown (`existing: null`, i.e. a net-new governed document).
 */
interface HomeEditorSession {
  readonly key: string;
  readonly existing: WikiNode | null;
  readonly initialRawMarkdown: string | null;
  readonly initialRationale: string | null;
  readonly initialNodeId: string | null;
  readonly initialTargetRelativePath: string | null;
}

/**
 * Human-readable author note seeded into `AtlasEditorPane`'s rationale field so the reason for the
 * rebase travels with any proposal the author files from the current canonical text (`WOS-49`).
 */
function buildRebaseRationaleNote(
  handoff: StaleProposalRebaseHandoff,
  translate: WikiWizTranslateFn,
): string {
  const lines: string[] = [translate("rebaseRationaleIntro")];

  const summary = handoff.plainSummary.trim();
  if (summary.length > 0) {
    lines.push("", translate("rebaseSummaryHeader"), summary);
  }

  const rationale = handoff.rationale.trim();
  if (rationale.length > 0) {
    lines.push("", translate("rebaseRationaleHeader"), rationale);
  }

  return lines.join("\n");
}

const CHAPTER_LOCALE_KEYS: Readonly<Record<WikiWizSpineChapterId, string>> = {
  "why-we-build": "chapterWhyWeBuild",
  "live-systems": "chapterLiveSystems",
  decisions: "chapterDecisions",
  guardrails: "chapterGuardrails",
  "future-direction": "chapterFutureDirection",
  "working-notes": "chapterWorkingNotes",
};

function interpolateMessage(
  template: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, paramName: string) =>
    paramName in params ? String(params[paramName]) : match,
  );
}

interface ShortcutKeyEvent {
  readonly key?: unknown;
  readonly metaKey?: unknown;
  readonly ctrlKey?: unknown;
  readonly altKey?: unknown;
  readonly shiftKey?: unknown;
  readonly isComposing?: unknown;
  readonly target?: unknown;
}

const GIT_WORKTREE_PATH_SEGMENT = /(?:^|[\\/])\.worktrees(?:[\\/]|$)/u;

/** Stable empty registries so `activeScope` keeps a constant identity before `D012` lands. */
const EMPTY_SILOS: readonly WikiWizSiloSummary[] = [] as const;
const EMPTY_COLLECTIONS: readonly WikiWizCollectionSummary[] = [] as const;
const RESTORED_TOAST_CLEAR_MS = 2500 as const;

/**
 * Deduplicates `workspace.status.availableWorkspaces` by canonical `workspaceId` so parallel
 * `.worktrees/*` checkouts registered in `$DSH_HOME/storages/workspace.json` never masquerade as
 * multiple vaults in a single-vault repository (`P-WOS-28`, `WOS-40`).
 */
export function dedupeAvailableWorkspaces(
  workspaces: readonly WorkspaceSummary[],
  activeWorkspace: WorkspaceSummary | null,
  selectedWorkspacePath?: string,
): readonly WorkspaceSummary[] {
  if (workspaces.length <= 1) {
    return workspaces;
  }
  const preferredPath = selectedWorkspacePath ?? activeWorkspace?.workspacePath ?? null;
  // Collect the first non-worktree path per `workspaceId` so linked `.worktrees/*` checkouts
  // collapse onto their primary repository without ever merging two distinct non-worktree vaults
  // that happen to share a `workspaceId` or display name.
  const primaryPathById = new Map<string, string>();
  for (const candidate of workspaces) {
    const isWorktree = GIT_WORKTREE_PATH_SEGMENT.test(candidate.workspacePath);
    const id = candidate.workspaceId.trim();
    if (!isWorktree && id.length > 0 && !primaryPathById.has(id)) {
      primaryPathById.set(id, candidate.workspacePath);
    }
  }
  const byKey = new Map<string, WorkspaceSummary>();
  for (const candidate of workspaces) {
    const isWorktree = GIT_WORKTREE_PATH_SEGMENT.test(candidate.workspacePath);
    const id = candidate.workspaceId.trim();
    const key =
      isWorktree && id.length > 0
        ? `worktree-or-primary:${id}`
        : !isWorktree && id.length > 0 && primaryPathById.get(id) === candidate.workspacePath
          ? `worktree-or-primary:${id}`
          : `path:${candidate.workspacePath}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, candidate);
      continue;
    }
    const candidateIsPreferred =
      preferredPath !== null && candidate.workspacePath === preferredPath;
    const existingIsPreferred =
      preferredPath !== null && existing.workspacePath === preferredPath;
    if (candidateIsPreferred && !existingIsPreferred) {
      byKey.set(key, candidate);
      continue;
    }
    if (!existingIsPreferred) {
      const existingIsWorktree = GIT_WORKTREE_PATH_SEGMENT.test(existing.workspacePath);
      if (existingIsWorktree && !isWorktree) {
        byKey.set(key, candidate);
      }
    }
  }
  return [...byKey.values()];
}

/**
 * Wraps `<WysiwygBodyEditor />` for `InlineDocumentProposals`'s `renderDraftEditor` slot (`D006`,
 * `P-WOS-29`, `WOS-40`): strips and byte-preserves YAML frontmatter + leading `# H1` so authors
 * edit visual prose blocks with zero raw `---` YAML leaks while `Edit and certify` receives a
 * lossless, schema-valid canonical Markdown document.
 */
function InlineProposalWysiwygSlot({
  markdown,
  onChangeMarkdown,
  catalogItems,
  catalogIndex,
  readOnly,
  t,
}: WysiwygDraftMarkdownEditorSlotProps): JSX.Element {
  const model = useMemo(() => parseMarkdownToDocumentModel(markdown), [markdown]);
  const bodyMarkdown = useMemo(() => serializeBlocksToMarkdown(model.blocks), [model]);

  return (
    <WysiwygBodyEditor
      markdown={bodyMarkdown}
      onChangeMarkdown={(nextBodyMarkdown) => {
        onChangeMarkdown(
          serializeDocumentModelToMarkdown({
            ...model,
            blocks: parseMarkdownBlocks(nextBodyMarkdown),
          }),
        );
      }}
      {...(catalogItems !== undefined ? { catalogItems } : {})}
      {...(catalogIndex !== undefined ? { catalogIndex } : {})}
      {...(readOnly !== undefined ? { readOnly } : {})}
      {...(t !== undefined ? { t } : {})}
    />
  );
}

/**
 * Conflict-free search shortcut predicate (`P-WOS-29` / `WOS-40`).
 *
 * - `Mod+Shift+K` (`metaKey || ctrlKey` + `shiftKey`) mirrors
 *   `WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS`.
 * - `/` opens search only outside editable elements so authors can type a literal slash in the
 *   governed Markdown editor, the WYSIWYG surface, and any `<input>` / `<textarea>`.
 *
 * The retired `Cmd+K` / `Ctrl+K` binding is deliberately **not** matched.
 */
function isSearchShortcutEvent(event: ShortcutKeyEvent): boolean {
  if (event.isComposing === true) {
    return false;
  }
  const key = typeof event.key === "string" ? event.key : "";
  const primaryModifier = event.metaKey === true || event.ctrlKey === true;
  if (primaryModifier && event.shiftKey === true && (key === "k" || key === "K")) {
    return true;
  }
  if (
    !primaryModifier &&
    event.shiftKey !== true &&
    event.altKey !== true &&
    key === "/"
  ) {
    return !isEditableShortcutTarget(event.target);
  }
  return false;
}

function useFallbackLocale(): undefined {
  return undefined;
}

/**
 * Locale fallback for hosts that expose neither `useLocale` nor `WikiWebShellHostAdapter.locale`.
 *
 * Reads `navigator.language` exactly once per mount inside an effect-free expression so the shell
 * stays deterministic under pre-rendered/SSR-ish harnesses that stub `navigator` (offline tests) and
 * never touches `node:*` (`D013`).
 */
function resolveBrowserLocale(): string {
  if (typeof navigator === "object" && navigator !== null) {
    const language = navigator.language;
    if (typeof language === "string" && language.trim().length > 0) {
      return language;
    }
  }
  return "en";
}

interface PreviousWorkspaceToastState {
  readonly workspacePath: string;
  readonly name: string;
}

const PULL_ON_QUIET_EVENT_DEBOUNCE_MS = 15_000;
const INBOX_REVISION_POLL_INTERVAL_MS = 2_500;

interface PerVaultSnapshotCache {
  readonly catalogItems: readonly NodeCatalogItem[];
  readonly catchUpData: TelemetryCatchUpResult | null;
  readonly catchUpResolved: boolean;
}

function isDocumentVisibleForPolling(): boolean {
  if (typeof document === "undefined" || document === null) {
    return false;
  }
  return document.visibilityState === undefined || document.visibilityState === "visible";
}

function resolveWorkspaceDisplayName(
  workspacePath: string,
  summary?: WorkspaceSummary | null,
): string {
  const summaryName = summary?.name?.trim();
  if (summaryName) {
    return sanitizeChromeText(summaryName);
  }
  const segments = workspacePath.split(/[\\/]/).filter((part) => part.length > 0);
  const base = segments[segments.length - 1] ?? workspacePath;
  return sanitizeChromeText(base);
}

function isRemoteBackupConfigured(status: StorageGetStatusResult | null): boolean {
  if (!status?.backup) {
    return false;
  }
  return (
    status.backup.enabled === true &&
    typeof status.backup.remoteUrl === "string" &&
    status.backup.remoteUrl.trim().length > 0
  );
}

function areCatalogItemsEquivalent(
  a: readonly NodeCatalogItem[],
  b: readonly NodeCatalogItem[],
): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) {
      return false;
    }
    if (
      left.id !== right.id ||
      left.title !== right.title ||
      (left.navTitle ?? null) !== (right.navTitle ?? null) ||
      (left.topic ?? null) !== (right.topic ?? null) ||
      left.type !== right.type ||
      left.status !== right.status ||
      (left.delivery ?? null) !== (right.delivery ?? null) ||
      left.needsReview !== right.needsReview ||
      left.contentSha256 !== right.contentSha256 ||
      left.relativePath !== right.relativePath ||
      (left.owningWorkspacePath ?? null) !== (right.owningWorkspacePath ?? null) ||
      (left.isLocal ?? true) !== (right.isLocal ?? true)
    ) {
      return false;
    }
  }
  return true;
}

function areCatchUpResultsEquivalent(
  a: TelemetryCatchUpResult | null,
  b: TelemetryCatchUpResult | null,
): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  if (
    a.workspaceId !== b.workspaceId ||
    (a.attentionCount ?? null) !== (b.attentionCount ?? null) ||
    (a.autoSavedTodayCount ?? 0) !== (b.autoSavedTodayCount ?? 0) ||
    (a.unresolvedMissCount ?? 0) !== (b.unresolvedMissCount ?? 0)
  ) {
    return false;
  }
  const aTargets = Array.isArray(a.pendingTargetNodeIds) ? a.pendingTargetNodeIds : [];
  const bTargets = Array.isArray(b.pendingTargetNodeIds) ? b.pendingTargetNodeIds : [];
  if (aTargets.length !== bTargets.length) {
    return false;
  }
  for (let i = 0; i < aTargets.length; i += 1) {
    if (aTargets[i] !== bTargets[i]) {
      return false;
    }
  }
  const aPending = Array.isArray(a.pendingProposals) ? a.pendingProposals : [];
  const bPending = Array.isArray(b.pendingProposals) ? b.pendingProposals : [];
  if (aPending.length !== bPending.length) {
    return false;
  }
  for (let i = 0; i < aPending.length; i += 1) {
    const left = aPending[i];
    const right = bPending[i];
    if (
      !left ||
      !right ||
      left.proposalId !== right.proposalId ||
      left.targetNodeId !== right.targetNodeId ||
      left.updatedAt !== right.updatedAt ||
      left.rationale !== right.rationale
    ) {
      return false;
    }
  }
  return true;
}

export function WikiWebShell({
  rpcClient,
  host,
  t: slotTranslate,
  useLocale,
  initialState,
  initialStatus = null,
  initialCatalog,
  initialCatchUp,
  focusRequest,
}: WikiWebShellProps): JSX.Element {
  useEffect(() => mountInboxStyles(), []);

  // Container-driven compact mode (`D013`: `<= 720px`). `@media` cannot see a narrow Activity Bar
  // sidebar on a wide monitor, so the shell measures its own root element and stamps
  // `data-ww-compact`, which every `*_VIEW_CSS` block keys off.
  const shellRootRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const [headerHeightPx, setHeaderHeightPx] = useState<number>(56);
  const {
    compact: compactViewport,
    narrowFlowLabel,
    widthPx: viewportWidthPx,
  } = useWikiWebCompactViewport(host, shellRootRef);
  const hostSurface = host?.surface ?? "full-page";
  const hostUpdateChannel = host?.updateChannel;
  const onExpandToFullPanel = host?.onExpandToFullPanel;
  const openExternalUrl = host?.openExternalUrl;
  const hostCopyText = host?.copyText;
  const preferHostCopyFirst =
    host?.preferHostCopyFirst ?? (hostUpdateChannel === "vscode");
  const reloadHostWindow = host?.reloadHostWindow;
  const openExtensionsView = host?.openExtensionsView;
  const subscribeVisibilityChanged = host?.subscribeVisibilityChanged;
  const frameClearanceTop = host?.frameClearancePx?.top;
  const frameClearanceLeading = host?.frameClearancePx?.leading;
  // `storageKeyPrefix` namespaces persisted navigation state so two Webview instances in different
  // workspaces cannot clobber each other (`D013`). Absent prefix keeps the historical key verbatim.
  const storageKeyPrefix = host?.storageKeyPrefix;
  const shellStorageKey =
    typeof storageKeyPrefix === "string" && storageKeyPrefix.length > 0
      ? `${storageKeyPrefix}${WIKIWEB_SHELL_STORAGE_KEY}`
      : WIKIWEB_SHELL_STORAGE_KEY;

  const hostTranslate = host?.translate;
  const hostLocale = host?.locale;
  const subscribeLocale = host?.subscribeLocale;

  const [adapterLocale, setAdapterLocale] = useState<string | undefined>(hostLocale);

  useEffect(() => {
    setAdapterLocale(hostLocale);
  }, [hostLocale]);

  useEffect(() => {
    if (typeof subscribeLocale !== "function") {
      return undefined;
    }
    return subscribeLocale((nextLocale: string) => {
      setAdapterLocale(nextLocale);
    });
  }, [subscribeLocale]);

  const localeSelector = useLocale ?? useFallbackLocale;
  const activeLocaleFromHook = localeSelector((snap) => snap.active);
  const activeLocale =
    activeLocaleFromHook ?? adapterLocale ?? hostLocale ?? resolveBrowserLocale();

  const t: WikiWizTranslateFn = useMemo(() => {
    const dictionary = activeLocale.toLowerCase().startsWith("zh")
      ? zhMessages
      : enMessages;
    const localFallback: WikiWizTranslateFn = (key, params) => {
      const raw = dictionary[key] ?? enMessages[key];
      const template = typeof raw === "string" ? raw : key;
      return interpolateMessage(template, params);
    };
    const hostTranslator =
      typeof slotTranslate === "function" ? slotTranslate : hostTranslate;
    if (typeof hostTranslator === "function") {
      return (key, params) => {
        const translated = hostTranslator(key, params);
        if (translated === key && (key in dictionary || key in enMessages)) {
          return localFallback(key, params);
        }
        return params !== undefined ? interpolateMessage(translated, params) : translated;
      };
    }
    return localFallback;
  }, [slotTranslate, hostTranslate, activeLocale]);

  const initialBootEligible = useMemo<boolean>(
    () =>
      initialState?.spineTarget === undefined &&
      initialState?.activeView === undefined &&
      !hasPersistedSpineTarget(undefined, shellStorageKey),
    [],
  );

  const [shellState, setShellState] = useState<WikiWebPersistedShellState>(() => {
    const resolved = resolveInitialShellState(
      readPersistedShellState(undefined, shellStorageKey),
      initialState,
    );
    if (
      initialBootEligible &&
      initialCatchUp !== undefined &&
      resolved.spineTarget?.kind === "primer"
    ) {
      const pending = countActionableProposals(initialCatchUp);
      const coldTarget = resolveColdStartSpineTarget({
        hasPersistedTarget: false,
        unreadCatchUpCount: pending,
      });
      if (coldTarget.kind === "catchup") {
        return {
          ...resolved,
          canvasMode: "read",
          spineTarget: CATCHUP_SPINE_TARGET,
          activeView: "overview",
        };
      }
    }
    return resolved;
  });

  const [statusResult, setStatusResult] = useState<WorkspaceStatusResult | null>(initialStatus);
  const [catalogItems, setCatalogItems] = useState<readonly NodeCatalogItem[]>(
    initialCatalog ?? [],
  );
  const [catalogLoading, setCatalogLoading] = useState<boolean>(initialCatalog === undefined);
  const [catchUpData, setCatchUpData] = useState<TelemetryCatchUpResult | null>(
    initialCatchUp ?? null,
  );
  const [catchUpResolved, setCatchUpResolved] = useState<boolean>(
    initialCatchUp !== undefined,
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [cmdkState, setCmdkState] = useState<CmdkOverlayState>(CLOSED_CMDK_STATE);
  const [mobileSpineOpen, setMobileSpineOpen] = useState<boolean>(false);
  /** `D024`: Unified scope-grouped Settings modal (`> 720px`) / full-pane sheet (`<= 720px`). */
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<WikiWizSettingsTabId>("connections");
  /** `D016` / `D024` §4: quiet plain-English `?` Help menu and passive update banner. */
  const [helpMenuOpen, setHelpMenuOpen] = useState<boolean>(false);
  const [updateResult, setUpdateResult] = useState<AppCheckUpdateResult | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const [updatePhase, setUpdatePhase] = useState<UpdateLifecyclePhase>("idle");
  const [updateApplyResult, setUpdateApplyResult] = useState<UpdateApplyResult | null>(null);
  const [updateErrorMessage, setUpdateErrorMessage] = useState<string | null>(null);
  const updateCheckInFlightRef = useRef<boolean>(false);
  const lastUpdateCheckAtRef = useRef<number>(0);
  const lastUpdateCheckOutcomeRef = useRef<"none" | "success" | "error">("none");
  const updatePhaseRef = useRef<UpdateLifecyclePhase>("idle");
  updatePhaseRef.current = updatePhase;
  /** `D018` / `D022` / `D023`: live storage sync health, global Background AI & host-open folders. */
  const [storageStatus, setStorageStatus] = useState<StorageGetStatusResult | null>(null);
  const [globalAiSettings, setGlobalAiSettings] = useState<AiGlobalSettings | null>(null);
  const [discoveredFolders, setDiscoveredFolders] = useState<
    readonly DiscoveredOpenFolder[] | undefined
  >(undefined);
  const [supportsNativePicker, setSupportsNativePicker] = useState<boolean | undefined>(undefined);
  const [explicitNoWorkspace, setExplicitNoWorkspace] = useState<boolean>(false);
  const [recentChangesActive, setRecentChangesActive] = useState<boolean>(false);
  const [undoToast, setUndoToast] = useState<ShellUndoToastState | null>(null);
  const undoToastSeqRef = useRef<number>(0);
  const [previousWorkspaceToast, setPreviousWorkspaceToast] =
    useState<PreviousWorkspaceToastState | null>(null);
  const lastPullAtRef = useRef<number>(0);
  const pullInFlightRef = useRef<boolean>(false);
  const storageStatusRef = useRef<StorageGetStatusResult | null>(null);
  storageStatusRef.current = storageStatus;
  const [activeDraftSeed, setActiveDraftSeed] = useState<WikiWizDraftSeed | null>(null);
  const [draftModeActive, setDraftModeActive] = useState<boolean>(false);
  const [rebaseSession, setRebaseSession] = useState<RebaseEditorSession | null>(null);
  const [homeEditorSession, setHomeEditorSession] = useState<HomeEditorSession | null>(null);
  const [proposalMutationNonce, setProposalMutationNonce] = useState<number>(0);
  const [mutatedTargetIds, setMutatedTargetIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );

  const mountedRef = useRef<boolean>(true);
  const refreshSeqRef = useRef<number>(0);
  const catchUpSeqRef = useRef<number>(0);
  const vaultCacheRef = useRef<Map<string, PerVaultSnapshotCache>>(new Map());
  const statusResultRef = useRef<WorkspaceStatusResult | null>(statusResult);
  statusResultRef.current = statusResult;
  const catalogItemsRef = useRef<readonly NodeCatalogItem[]>(catalogItems);
  catalogItemsRef.current = catalogItems;
  const catchUpDataRef = useRef<TelemetryCatchUpResult | null>(catchUpData);
  catchUpDataRef.current = catchUpData;
  const catchUpResolvedRef = useRef<boolean>(catchUpResolved);
  catchUpResolvedRef.current = catchUpResolved;
  const lastSeenProposalRevisionRef = useRef<string | null>(null);
  const lastSeenRevisionScopeRef = useRef<string>("");
  const revisionPollInFlightRef = useRef<boolean>(false);
  const pendingAttentionCountRef = useRef<number | undefined>(undefined);
  const activeWorkspacePathRef = useRef<string>("");

  const proposalMutationNonceRef = useRef<number>(proposalMutationNonce);
  proposalMutationNonceRef.current = proposalMutationNonce;
  const preMutationNodeRef = useRef<Map<string, WikiNode>>(new Map());
  const proposalListCacheRef = useRef<
    Map<string, Promise<Awaited<ReturnType<WikiWizRpcClient["listProposals"]>>>>
  >(new Map());

  // Cold-start routing (`P-WOS-28` / `WOS-40`): the default spine target is `{ kind: "primer" }`.
  // A *fresh boot* (no persisted target, no explicit `initialState.spineTarget`) upgrades to
  // `{ kind: "catchup" }` exactly once, and only when `unreadCatchUpCount > 0`.
  const coldStartEligibleRef = useRef<boolean>(initialBootEligible);
  const coldStartSettledRef = useRef<boolean>(initialCatchUp !== undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Measure header height so compact fixed popovers dock cleanly below wrapped multi-row toolbars.
  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl || typeof headerEl.getBoundingClientRect !== "function") {
      return undefined;
    }
    const updateHeight = (): void => {
      const next = Math.ceil(headerEl.getBoundingClientRect().height);
      if (Number.isFinite(next) && next > 0) {
        setHeaderHeightPx((prev) => (prev === next ? prev : next));
      }
    };
    updateHeight();
    const ResizeObserverCtor = (
      globalThis as { ResizeObserver?: typeof ResizeObserver }
    ).ResizeObserver;
    if (typeof ResizeObserverCtor === "function") {
      const observer = new ResizeObserverCtor(updateHeight);
      observer.observe(headerEl);
      return () => observer.disconnect();
    }
    return undefined;
  }, [compactViewport]);

  // Discover host-open folders (`D022` §3) and subscribe to live VS Code folder changes.
  useEffect(() => {
    let cancelled = false;
    if (typeof rpcClient.discoverOpenFolders === "function") {
      void rpcClient
        .discoverOpenFolders({ includeInitialized: true })
        .then((res) => {
          if (cancelled || !mountedRef.current || !res) {
            return;
          }
          if (Array.isArray(res.folders)) {
            setDiscoveredFolders(res.folders);
          }
          if (typeof res.supportsNativePicker === "boolean") {
            setSupportsNativePicker(res.supportsNativePicker);
          }
        })
        .catch(() => {
          // Gracefully degrade when older hosts/mocks return -32601 / UNIMPLEMENTED.
        });
    }
    const win = typeof globalThis.window !== "undefined" ? globalThis.window : undefined;
    if (!win || typeof win.addEventListener !== "function") {
      return () => {
        cancelled = true;
      };
    }
    const handleFoldersChanged = (event: Event): void => {
      const detail = (event as { readonly detail?: { readonly folders?: unknown } }).detail;
      if (detail && Array.isArray(detail.folders)) {
        setDiscoveredFolders(detail.folders as readonly DiscoveredOpenFolder[]);
      }
    };
    win.addEventListener("ww:workspace-folders-changed", handleFoldersChanged as EventListener);
    return () => {
      cancelled = true;
      win.removeEventListener(
        "ww:workspace-folders-changed",
        handleFoldersChanged as EventListener,
      );
    };
  }, [rpcClient]);

  // Hydrate global Background AI settings (`D023`) cleanly when supported by host.
  useEffect(() => {
    if (typeof rpcClient.getGlobalAiSettings !== "function") {
      return undefined;
    }
    let cancelled = false;
    void rpcClient
      .getGlobalAiSettings(
        shellState.workspacePath !== undefined ? { workspacePath: shellState.workspacePath } : {},
      )
      .then((res) => {
        if (!cancelled && mountedRef.current && res && typeof res === "object" && "capabilities" in res) {
          setGlobalAiSettings(res);
        }
      })
      .catch(() => {
        // Older hosts/mocks without `ai.getGlobalSettings` keep default capabilities.
      });
    return () => {
      cancelled = true;
    };
  }, [rpcClient, shellState.workspacePath]);

  const triggerQuietPull = useCallback(
    (statusOverride?: StorageGetStatusResult | null): void => {
      if (typeof rpcClient.syncStorageNow !== "function") {
        return;
      }
      const effectiveStatus = statusOverride ?? storageStatusRef.current;
      if (!isRemoteBackupConfigured(effectiveStatus)) {
        return;
      }
      const now = Date.now();
      if (pullInFlightRef.current || now - lastPullAtRef.current < PULL_ON_QUIET_EVENT_DEBOUNCE_MS) {
        return;
      }
      lastPullAtRef.current = now;
      pullInFlightRef.current = true;
      const targetWorkspacePath =
        shellState.workspacePath ??
        effectiveStatus?.workspacePath ??
        (activeWorkspacePath.length > 0 ? activeWorkspacePath : undefined);
      void rpcClient
        .syncStorageNow({
          ...(targetWorkspacePath !== undefined && targetWorkspacePath.length > 0
            ? { workspacePath: targetWorkspacePath }
            : {}),
          pull: true,
          push: false,
        })
        .then((synced) => {
          if (mountedRef.current && synced?.status) {
            setStorageStatus(synced.status);
          }
        })
        .catch(() => {
          // Offline-safe (`D018` §5.1): quiet pulls stay silent on network errors.
        })
        .finally(() => {
          pullInFlightRef.current = false;
        });
    },
    [rpcClient, shellState.workspacePath],
  );

  const triggerQuietPullRef = useRef<(statusOverride?: StorageGetStatusResult | null) => void>(
    () => {},
  );
  triggerQuietPullRef.current = triggerQuietPull;

  // Hydrate storage sync health (`D018`) cleanly when supported by host.
  useEffect(() => {
    lastPullAtRef.current = 0;
    if (typeof rpcClient.getStorageStatus !== "function") {
      return undefined;
    }
    let cancelled = false;
    void rpcClient
      .getStorageStatus(
        shellState.workspacePath !== undefined ? { workspacePath: shellState.workspacePath } : {},
      )
      .then((res) => {
        if (!cancelled && mountedRef.current && res && typeof res === "object" && "syncHealth" in res) {
          setStorageStatus(res);
          triggerQuietPull(res);
        }
      })
      .catch(() => {
        // Older hosts/mocks without `storage.getStatus` stay silent.
      });
    return () => {
      cancelled = true;
    };
  }, [rpcClient, shellState.workspacePath, triggerQuietPull]);

  // Non-blocking 7-second (`TWO_TIER_UNDO_QUIET_WINDOW_MS`) auto-dismiss timer with clean teardown.
  useEffect(() => {
    if (!undoToast || undoToast.busy) {
      return undefined;
    }
    const timeoutMs =
      undoToast.status === "restored" ? RESTORED_TOAST_CLEAR_MS : TWO_TIER_UNDO_QUIET_WINDOW_MS;
    const timerId = setTimeout(() => {
      setUndoToast((current) =>
        current && current.id === undoToast.id ? null : current,
      );
    }, timeoutMs);
    return () => {
      clearTimeout(timerId);
    };
  }, [undoToast?.id, undoToast?.status, undoToast?.busy]);

  // Non-blocking throttled passive update check (`D014` §1a, `D016`, `WOS-117`, `WOS-200`, `WOS-210`):
  // - Mount-time check (`force: false`)
  // - Re-checks on window `focus`, `document` `visibilitychange` (`visible`), host
  //   `subscribeVisibilityChanged` (`true`), and visibility-gated 30-minute interval
  // - Single-flight lock, 5-minute success cooldown, 60-second error retry floor
  // - Strictly zero-noise when up-to-date, disabled, offline, or unsupported
  const runPassiveUpdateCheck = useCallback(() => {
    if (typeof rpcClient.checkUpdate !== "function") {
      return;
    }
    if (updateCheckInFlightRef.current) {
      return;
    }
    if (updatePhaseRef.current === "updating" || updatePhaseRef.current === "restart-required") {
      return;
    }
    const now = Date.now();
    const lastAt = lastUpdateCheckAtRef.current;
    const lastOutcome = lastUpdateCheckOutcomeRef.current;
    if (lastAt > 0) {
      const cooldownMs =
        lastOutcome === "success"
          ? 5 * 60 * 1000
          : lastOutcome === "error"
            ? 60 * 1000
            : 0;
      if (cooldownMs > 0 && now - lastAt < cooldownMs) {
        return;
      }
    }
    updateCheckInFlightRef.current = true;
    void rpcClient
      .checkUpdate({
        force: false,
        ...(hostUpdateChannel !== undefined ? { hostChannel: hostUpdateChannel } : {}),
      })
      .then((result) => {
        lastUpdateCheckAtRef.current = Date.now();
        lastUpdateCheckOutcomeRef.current =
          result.status === "offline" || result.status === "error" ? "error" : "success";
        if (mountedRef.current) {
          setUpdateResult(result);
        }
      })
      .catch(() => {
        lastUpdateCheckAtRef.current = Date.now();
        lastUpdateCheckOutcomeRef.current = "error";
        // Strictly silent on passive check failures.
      })
      .finally(() => {
        updateCheckInFlightRef.current = false;
      });
  }, [rpcClient, hostUpdateChannel]);

  useEffect(() => {
    runPassiveUpdateCheck();
    const win =
      typeof globalThis !== "undefined"
        ? (globalThis as {
            window?: {
              addEventListener?: (type: string, listener: () => void) => void;
              removeEventListener?: (type: string, listener: () => void) => void;
            };
          }).window
        : undefined;
    const doc =
      typeof globalThis !== "undefined"
        ? (globalThis as {
            document?: {
              visibilityState?: string;
              addEventListener?: (type: string, listener: () => void) => void;
              removeEventListener?: (type: string, listener: () => void) => void;
            };
          }).document
        : undefined;

    const onFocus = (): void => {
      runPassiveUpdateCheck();
    };
    const onVisibilityChange = (): void => {
      if (doc?.visibilityState === "visible") {
        runPassiveUpdateCheck();
      }
    };

    if (typeof win?.addEventListener === "function") {
      win.addEventListener("focus", onFocus);
    }
    if (typeof doc?.addEventListener === "function") {
      doc.addEventListener("visibilitychange", onVisibilityChange);
    }
    const unsubHostVisibility =
      typeof subscribeVisibilityChanged === "function"
        ? subscribeVisibilityChanged((visible: boolean) => {
            if (visible) {
              runPassiveUpdateCheck();
            }
          })
        : undefined;

    const intervalId =
      typeof setInterval === "function"
        ? setInterval(() => {
            if (doc?.visibilityState === "hidden") {
              return;
            }
            runPassiveUpdateCheck();
          }, 30 * 60 * 1000)
        : undefined;

    return () => {
      if (typeof win?.removeEventListener === "function") {
        win.removeEventListener("focus", onFocus);
      }
      if (typeof doc?.removeEventListener === "function") {
        doc.removeEventListener("visibilitychange", onVisibilityChange);
      }
      unsubHostVisibility?.();
      if (intervalId !== undefined && typeof clearInterval === "function") {
        clearInterval(intervalId);
      }
    };
  }, [runPassiveUpdateCheck, subscribeVisibilityChanged]);

  const catalogIndex = useMemo(() => buildNodeTitleIndex(catalogItems), [catalogItems]);

  // Standalone full-stage editors (`Edit against current doc` and `Home` edit/bootstrap) replace
  // `AtlasView` in the `Read` stage, so they must mount `atlas.css` themselves (`AtlasView` disposes
  // the ref-counted `<style>` tag on unmount).
  useEffect(() => {
    if (rebaseSession === null && homeEditorSession === null) {
      return;
    }
    return mountAtlasStyles();
  }, [rebaseSession, homeEditorSession]);

  const updateShellState = useCallback(
    (updater: (prev: WikiWebPersistedShellState) => WikiWebPersistedShellState) => {
      setShellState((prev) => {
        const next = updater(prev);
        writePersistedShellState(next, undefined, shellStorageKey);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    if (coldStartSettledRef.current || !coldStartEligibleRef.current || !catchUpResolved) {
      return;
    }
    coldStartSettledRef.current = true;
    const pending = countActionableProposals(catchUpData);
    const coldStartTarget = resolveColdStartSpineTarget({
      hasPersistedTarget: false,
      unreadCatchUpCount: pending,
    });
    if (coldStartTarget.kind !== "catchup") {
      return;
    }
    updateShellState((prev) =>
      prev.spineTarget?.kind === "primer"
        ? {
            ...prev,
            canvasMode: "read",
            spineTarget: CATCHUP_SPINE_TARGET,
            activeView: "overview",
          }
        : prev,
    );
  }, [catchUpData, catchUpResolved, updateShellState]);

  const refreshWorkspaceStatus = useCallback(async () => {
    const seq = refreshSeqRef.current + 1;
    refreshSeqRef.current = seq;
    const scopePath = shellState.workspacePath;
    const scopeParams = {
      scopeMode: shellState.scopeMode,
      ...(scopePath !== undefined ? { workspacePath: scopePath } : {}),
    };
    // `D021` (`spaces_and_groups_deferred_post_v1=true`): Spaces UI is hidden in v1.0, so request
    // workspaces across all silos instead of filtering by `activeSiloId` and stranding any vault
    // registered under a non-default `siloId`.
    const statusParams = {
      ...scopeParams,
      includeAllSilos: true,
    };

    const existingStatus = statusResultRef.current;
    const isBackgroundRefresh =
      existingStatus !== null &&
      (scopePath === undefined ||
        existingStatus.currentWorkspace?.workspacePath === scopePath);

    let resolvedInitialized = true;
    let resolvedNoWorkspace = false;
    let resolvedWorkspacePath = scopePath ?? "";
    let settledStatus: WorkspaceStatusResult | undefined;
    let settledStatusError: string | null | undefined;
    let settledCatalog: readonly NodeCatalogItem[] | undefined;
    let settledCatchUp: TelemetryCatchUpResult | null | undefined;
    let settledCatchUpResolved = false;

    const statusPromise = (async () => {
      try {
        const res = await rpcClient.workspaceStatus(statusParams);
        if (!mountedRef.current || refreshSeqRef.current !== seq) {
          return;
        }
        resolvedNoWorkspace = res.noWorkspace === true;
        resolvedInitialized = !resolvedNoWorkspace && res.initialized !== false;
        if (resolvedWorkspacePath.length === 0 && res.currentWorkspace?.workspacePath) {
          resolvedWorkspacePath = res.currentWorkspace.workspacePath;
        }
        settledStatus = res;
        settledStatusError = null;
        if (!isBackgroundRefresh) {
          setStatusResult(res);
          setStatusNotice(null);
          if (!resolvedInitialized || resolvedNoWorkspace) {
            setCatchUpData(null);
            setCatchUpResolved(true);
            settledCatchUp = null;
            settledCatchUpResolved = true;
            if (initialCatalog === undefined) {
              setCatalogItems([]);
              setCatalogLoading(false);
              settledCatalog = [];
            }
          }
        }
      } catch (err) {
        if (!mountedRef.current || refreshSeqRef.current !== seq) {
          return;
        }
        const message =
          err instanceof WikiWizRpcClientError && err.code === "UNIMPLEMENTED"
            ? t("statusHostPendingEngine")
            : `${t("statusHostErrorPrefix")} ${sanitizeChromeText(
                err instanceof Error ? err.message : String(err),
              )}`;
        settledStatusError = message;
        if (!isBackgroundRefresh) {
          setStatusNotice(message);
        }
      }
    })();

    const catchUpPromise = (async () => {
      if (
        initialCatchUp !== undefined &&
        catchUpDataRef.current === initialCatchUp &&
        !catchUpResolvedRef.current
      ) {
        return;
      }
      try {
        const res = await callTelemetryCatchUp(rpcClient, scopeParams);
        if (mountedRef.current && refreshSeqRef.current === seq) {
          settledCatchUp = res;
          settledCatchUpResolved = true;
          if (!isBackgroundRefresh) {
            if (!areCatchUpResultsEquivalent(catchUpDataRef.current, res)) {
              catchUpDataRef.current = res;
              setCatchUpData(res);
            }
            setCatchUpResolved(true);
          }
        }
      } catch {
        // Optional Sprint 2 telemetry hydration: degrade calmly when unmocked or offline.
        if (mountedRef.current && refreshSeqRef.current === seq) {
          settledCatchUpResolved = true;
          if (!isBackgroundRefresh) {
            setCatchUpResolved(true);
          }
        }
      }
    })();

    const catalogPromise = (async () => {
      if (initialCatalog !== undefined) {
        return;
      }
      const cacheKey = scopePath ?? activeWorkspacePathRef.current;
      const hasCachedCatalog =
        catalogItemsRef.current.length > 0 ||
        (cacheKey.length > 0 && vaultCacheRef.current.has(cacheKey));
      if (!hasCachedCatalog) {
        setCatalogLoading(true);
      }
      try {
        const catalogRes = await rpcClient.listNodes({
          ...scopeParams,
          limit: 500,
        });
        if (mountedRef.current && refreshSeqRef.current === seq) {
          settledCatalog = catalogRes.items;
          if (!isBackgroundRefresh) {
            if (!areCatalogItemsEquivalent(catalogItemsRef.current, catalogRes.items)) {
              catalogItemsRef.current = catalogRes.items;
              setCatalogItems(catalogRes.items);
            }
          }
        }
      } catch {
        // Individual views surface their own RPC errors if needed.
      } finally {
        if (!isBackgroundRefresh && mountedRef.current && refreshSeqRef.current === seq) {
          setCatalogLoading(false);
        }
      }
    })();

    await Promise.all([statusPromise, catchUpPromise, catalogPromise]);
    if (!mountedRef.current || refreshSeqRef.current !== seq) {
      return;
    }

    if (isBackgroundRefresh) {
      if (settledStatus !== undefined) {
        setStatusResult(settledStatus);
      }
      if (settledStatusError !== undefined) {
        setStatusNotice(settledStatusError);
      }
      if (!resolvedInitialized || resolvedNoWorkspace) {
        if (catchUpDataRef.current !== null) {
          catchUpDataRef.current = null;
          setCatchUpData(null);
        }
        setCatchUpResolved(true);
        if (initialCatalog === undefined) {
          if (catalogItemsRef.current.length > 0) {
            catalogItemsRef.current = [];
            setCatalogItems([]);
          }
          setCatalogLoading(false);
        }
        return;
      }
      if (
        settledCatchUp !== undefined &&
        !areCatchUpResultsEquivalent(catchUpDataRef.current, settledCatchUp)
      ) {
        catchUpDataRef.current = settledCatchUp;
        setCatchUpData(settledCatchUp);
      }
      if (settledCatchUpResolved) {
        setCatchUpResolved(true);
      }
      if (initialCatalog === undefined) {
        if (
          settledCatalog !== undefined &&
          !areCatalogItemsEquivalent(catalogItemsRef.current, settledCatalog)
        ) {
          catalogItemsRef.current = settledCatalog;
          setCatalogItems(settledCatalog);
        }
        setCatalogLoading(false);
      }
    } else if (!resolvedInitialized || resolvedNoWorkspace) {
      setCatchUpData(null);
      if (initialCatalog === undefined) {
        setCatalogItems([]);
      }
      return;
    }

    if (resolvedWorkspacePath.length > 0) {
      const prevCached = vaultCacheRef.current.get(resolvedWorkspacePath);
      vaultCacheRef.current.set(resolvedWorkspacePath, {
        catalogItems: settledCatalog ?? prevCached?.catalogItems ?? [],
        catchUpData:
          settledCatchUp !== undefined ? settledCatchUp : (prevCached?.catchUpData ?? null),
        catchUpResolved: settledCatchUpResolved || (prevCached?.catchUpResolved ?? false),
      });
    }
  }, [
    rpcClient,
    shellState.scopeMode,
    shellState.workspacePath,
    t,
    initialCatalog,
    initialCatchUp,
  ]);

  useEffect(() => {
    void refreshWorkspaceStatus();
  }, [shellState.scopeMode, shellState.workspacePath, rpcClient]);

  // Tesler's Law: refresh `workspace.status` + `telemetry.catchUp` quietly on window focus
  useEffect(() => {
    const win = globalThis.window;
    if (!win || typeof win.addEventListener !== "function") {
      return undefined;
    }
    const handleFocus = (): void => {
      void refreshWorkspaceStatus();
      triggerQuietPull();
    };
    const doc = globalThis.document;
    const handleVisibilityChange = (): void => {
      if (doc && doc.visibilityState === "visible") {
        void refreshWorkspaceStatus();
        triggerQuietPull();
      }
    };
    win.addEventListener("focus", handleFocus);
    doc?.addEventListener?.("visibilitychange", handleVisibilityChange);
    return () => {
      win.removeEventListener("focus", handleFocus);
      doc?.removeEventListener?.("visibilitychange", handleVisibilityChange);
    };
  }, [refreshWorkspaceStatus, triggerQuietPull]);

  // Global `/` and `Mod+Shift+K` toggle plus `Escape` handler for overlays (`WOS-40`).
  useEffect(() => {
    const win = globalThis.window;
    if (!win || typeof win.addEventListener !== "function") {
      return undefined;
    }
    const handleWindowKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) {
        return;
      }
      const key = typeof event.key === "string" ? event.key : "";
      if (isSearchShortcutEvent(event)) {
        event.preventDefault?.();
        setCmdkState((prev) => (prev.open ? CLOSED_CMDK_STATE : { open: true }));
        return;
      }
      if (key === "Escape") {
        if (cmdkState.open) {
          event.preventDefault?.();
          setCmdkState(CLOSED_CMDK_STATE);
          return;
        }
        if (mobileSpineOpen) {
          event.preventDefault?.();
          setMobileSpineOpen(false);
        }
      }
    };
    win.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      win.removeEventListener("keydown", handleWindowKeyDown);
    };
  }, [cmdkState.open, mobileSpineOpen]);

  const statusNoWorkspace = statusResult?.noWorkspace === true;
  const activeWorkspaceSummary: WorkspaceSummary | null =
    explicitNoWorkspace || statusNoWorkspace
      ? null
      : (statusResult?.currentWorkspace ?? null);

  /**
   * `D011` (`WOS-72` / `WOS-76`): the Host now reports `initialized: false` for a folder with no
   * `.wikiwiz/config.yaml` instead of throwing `VAULT_NOT_FOUND`. An absent flag (older Hosts)
   * keeps the initialized behaviour so nothing regresses outside brownfield folders.
   */
  const workspaceInitialized = !statusNoWorkspace && statusResult?.initialized !== false;

  // An uninitialized folder has no documents and no proposals, so `Home` is the only calm
  // destination: pin the narrative Home stage and clear any stale status banner instead of
  // letting a cold-start catch-up jump or a persisted catch-up target strand the reader.
  useEffect(() => {
    if (workspaceInitialized) {
      return;
    }
    setStatusNotice(null);
    updateShellState((prev) =>
      prev.spineTarget?.kind === "primer" && prev.canvasMode === "read"
        ? prev
        : {
            ...prev,
            canvasMode: "read",
            spineTarget: PRIMER_SPINE_TARGET,
            activeView: "overview",
            selectedProposalId: null,
          },
    );
  }, [updateShellState, workspaceInitialized]);

  const rawAvailableWorkspaces: readonly WorkspaceSummary[] =
    statusResult?.availableWorkspaces ??
    (activeWorkspaceSummary ? [activeWorkspaceSummary] : []);
  const availableWorkspaces: readonly WorkspaceSummary[] = useMemo(
    () =>
      dedupeAvailableWorkspaces(
        rawAvailableWorkspaces,
        activeWorkspaceSummary,
        shellState.workspacePath,
      ),
    [rawAvailableWorkspaces, activeWorkspaceSummary, shellState.workspacePath],
  );

  /**
   * `D012` (`WOS-82`): Life Silo / Collection registry, scoped strictly to the active silo so
   * unrelated life contexts stay walled off in the grouped workspace switcher. Empty registry silos
   * (`workspaceCount === 0`, such as an unused `default` bucket) stay hidden unless selected.
   */
  const silos: readonly WikiWizSiloSummary[] = statusResult?.silos ?? EMPTY_SILOS;
  const collections: readonly WikiWizCollectionSummary[] =
    statusResult?.collections ?? EMPTY_COLLECTIONS;
  const activeSiloId = resolveActiveSiloId({
    silos,
    requestedSiloId: shellState.activeSiloId,
    workspaceSiloId: activeWorkspaceSummary?.siloId,
  });

  const activeWorkspacePath =
    shellState.workspacePath ?? activeWorkspaceSummary?.workspacePath ?? "";
  activeWorkspacePathRef.current = activeWorkspacePath;

  const isWelcomeRootSentinel =
    !workspaceInitialized &&
    availableWorkspaces.length <= 1 &&
    activeWorkspaceSummary !== null &&
    /(?:^|[\\/])(?:welcome-root|wikiwiz-vscode-welcome)$/u.test(
      activeWorkspaceSummary.workspacePath,
    );
  const noWorkspaceActive =
    explicitNoWorkspace ||
    statusNoWorkspace ||
    isWelcomeRootSentinel ||
    (statusResult !== null &&
      activeWorkspaceSummary === null &&
      availableWorkspaces.length === 0);

  const statusLoaded = statusResult !== null;

  const refreshCatchUpOnly = useCallback(async () => {
    const scopePath = activeWorkspacePathRef.current;
    const seq = catchUpSeqRef.current + 1;
    catchUpSeqRef.current = seq;
    const scopeParams = {
      scopeMode: shellState.scopeMode,
      ...(scopePath.length > 0 ? { workspacePath: scopePath } : {}),
    };
    try {
      const res = await callTelemetryCatchUp(rpcClient, scopeParams);
      if (!mountedRef.current || catchUpSeqRef.current !== seq) {
        return;
      }
      if (!areCatchUpResultsEquivalent(catchUpDataRef.current, res)) {
        catchUpDataRef.current = res;
        setCatchUpData(res);
      }
      setCatchUpResolved(true);
      if (scopePath.length > 0) {
        const prevCached = vaultCacheRef.current.get(scopePath);
        vaultCacheRef.current.set(scopePath, {
          catalogItems: prevCached?.catalogItems ?? [],
          catchUpData: res,
          catchUpResolved: true,
        });
      }
    } catch {
      // Quiet background badge refresh stays silent on transient errors.
    }
  }, [rpcClient, shellState.scopeMode]);

  // Visible-only local SQLite revision poller (`D014`/`D018`/`D019`): never triggers `storage.syncNow`.
  // When `proposals.getRevision` changes (or pendingCount diverges), silently refreshes an open
  // `<InboxView>` and updates `catchUpData` so the sidebar Inbox badge stays live without a manual
  // Refresh button (`D005`).
  useEffect(() => {
    const scopeKey = `${shellState.scopeMode}:${activeWorkspacePath}`;
    if (lastSeenRevisionScopeRef.current !== scopeKey) {
      lastSeenRevisionScopeRef.current = scopeKey;
      lastSeenProposalRevisionRef.current = null;
      revisionPollInFlightRef.current = false;
    }
    if (
      !statusLoaded ||
      noWorkspaceActive ||
      !workspaceInitialized ||
      typeof rpcClient.getProposalsRevision !== "function" ||
      typeof globalThis.setInterval !== "function" ||
      typeof globalThis.clearInterval !== "function"
    ) {
      return undefined;
    }
    const getRevision = rpcClient.getProposalsRevision.bind(rpcClient);
    let cancelled = false;
    const pollOnce = (): void => {
      if (
        cancelled ||
        !mountedRef.current ||
        revisionPollInFlightRef.current ||
        !isDocumentVisibleForPolling()
      ) {
        return;
      }
      revisionPollInFlightRef.current = true;
      void getRevision({
        scopeMode: shellState.scopeMode,
        ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
      })
        .then((res) => {
          if (
            cancelled ||
            !mountedRef.current ||
            lastSeenRevisionScopeRef.current !== scopeKey ||
            !res ||
            typeof res.revision !== "string"
          ) {
            return;
          }
          const displayedPending = pendingAttentionCountRef.current;
          const countDiverged =
            typeof res.pendingCount === "number" &&
            displayedPending !== undefined &&
            res.pendingCount !== displayedPending;
          const previousRevision = lastSeenProposalRevisionRef.current;
          lastSeenProposalRevisionRef.current = res.revision;
          if (previousRevision === null) {
            if (countDiverged) {
              proposalListCacheRef.current.clear();
              setProposalMutationNonce((prev) => prev + 1);
              void refreshCatchUpOnly();
            }
            return;
          }
          if (res.revision !== previousRevision || countDiverged) {
            proposalListCacheRef.current.clear();
            setProposalMutationNonce((prev) => prev + 1);
            void refreshCatchUpOnly();
          }
        })
        .catch(() => {
          // Gracefully degrade when older hosts/mocks do not implement `proposals.getRevision`.
        })
        .finally(() => {
          revisionPollInFlightRef.current = false;
        });
    };
    const timerId = globalThis.setInterval(pollOnce, INBOX_REVISION_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      globalThis.clearInterval(timerId);
    };
  }, [
    rpcClient,
    shellState.scopeMode,
    activeWorkspacePath,
    statusLoaded,
    noWorkspaceActive,
    workspaceInitialized,
    refreshCatchUpOnly,
  ]);

  // Sub-second host push subscription (VS Code / DSH adapter) when available.
  const subscribeInboxChanges = host?.subscribeInboxChanges;
  useEffect(() => {
    if (
      typeof subscribeInboxChanges !== "function" ||
      !statusLoaded ||
      noWorkspaceActive ||
      !workspaceInitialized
    ) {
      return undefined;
    }
    return subscribeInboxChanges(() => {
      if (!mountedRef.current) {
        return;
      }
      proposalListCacheRef.current.clear();
      setProposalMutationNonce((prev) => prev + 1);
      void refreshCatchUpOnly();
    });
  }, [
    subscribeInboxChanges,
    statusLoaded,
    noWorkspaceActive,
    workspaceInitialized,
    refreshCatchUpOnly,
  ]);

  const connectionIndicator = useMemo(
    () => describeWorkspaceConnectionIndicator(activeWorkspaceSummary, availableWorkspaces, t),
    [activeWorkspaceSummary, availableWorkspaces, t],
  );
  const connectedCount = useMemo(
    () =>
      noWorkspaceActive
        ? 0
        : countConnectedPeerProjects(activeWorkspaceSummary, availableWorkspaces),
    [noWorkspaceActive, activeWorkspaceSummary, availableWorkspaces],
  );
  const syncPausedVisible = useMemo(
    () =>
      noWorkspaceActive ? false : isSyncPausedVisible(activeWorkspaceSummary, storageStatus),
    [noWorkspaceActive, activeWorkspaceSummary, storageStatus],
  );
  const planeBAvailable = useMemo<boolean | undefined>(() => {
    if (
      globalAiSettings?.capabilities &&
      typeof globalAiSettings.capabilities.supportsInlineSimplify === "boolean"
    ) {
      return globalAiSettings.capabilities.supportsInlineSimplify;
    }
    return undefined;
  }, [globalAiSettings]);
  const planeAAvailable =
    globalAiSettings?.capabilities?.planeA === "direct" ||
    globalAiSettings?.capabilities?.planeA === "host-agent";
  const supportsCodingAgentHandoff =
    host?.supportsCodingAgentHandoff === false
      ? false
      : host?.supportsCodingAgentHandoff === true
        ? true
        : globalAiSettings?.capabilities?.planeA === "coding-agent-handoff";
  const codingAgentHandoffMode = host?.codingAgentHandoffMode;
  const inboxCombineMode: InboxCombineMode = planeAAvailable
    ? "ai"
    : codingAgentHandoffMode === "direct-chat"
      ? "direct-chat"
      : "manual-prompt";

  const boundaryRpc: WikiWizRpcClient = useMemo(() => {
    const configure = rpcClient.configureWorkspaceBoundary;
    const configurePlanning = rpcClient.configurePlanning;
    if (shellState.workspacePath === undefined) {
      return rpcClient;
    }
    const scopedWorkspacePath = shellState.workspacePath;
    return {
      ...rpcClient,
      ...(typeof configure === "function"
        ? {
            configureWorkspaceBoundary: (params, callOptions) =>
              configure(
                {
                  workspacePath: scopedWorkspacePath,
                  ...params,
                },
                callOptions,
              ),
          }
        : {}),
      ...(typeof configurePlanning === "function"
        ? {
            configurePlanning: (params, callOptions) =>
              configurePlanning(
                {
                  workspacePath: scopedWorkspacePath,
                  ...params,
                },
                callOptions,
              ),
          }
        : {}),
    };
  }, [rpcClient, shellState.workspacePath]);

  const activeScope: WikiWebActiveScope = useMemo(
    () => ({
      mode: shellState.scopeMode,
      ...(shellState.workspacePath !== undefined
        ? { workspacePath: shellState.workspacePath }
        : {}),
      ...(activeSiloId !== null ? { activeSiloId } : {}),
      workspaceSummary: activeWorkspaceSummary,
      silos,
      collections,
    }),
    [
      shellState.scopeMode,
      shellState.workspacePath,
      activeSiloId,
      activeWorkspaceSummary,
      silos,
      collections,
    ],
  );

  const effectiveCanvasMode: WikiWizCanvasMode =
    noWorkspaceActive || !workspaceInitialized
      ? "read"
      : (shellState.canvasMode ?? (shellState.activeView === "lineage" ? "flow" : "read"));

  const effectiveSpineTarget: WikiWizSpineTarget =
    noWorkspaceActive || !workspaceInitialized
      ? PRIMER_SPINE_TARGET
      : (shellState.spineTarget ??
        (shellState.activeView === "atlas" && shellState.selectedNodeId
          ? { kind: "doc", nodeId: shellState.selectedNodeId }
          : PRIMER_SPINE_TARGET));

  const effectiveSpineWidthPx = clampSpineWidthPx(
    shellState.spineWidthPx ?? WIKIWIZ_SPINE_WIDTH_BOUNDS.default,
  );

  const pendingTargetSet = useMemo(
    () => buildPendingTargetNodeSet(catchUpData),
    [catchUpData],
  );

  const unreadAttentionCount = useMemo<number | undefined>(() => {
    if (catchUpData !== null) {
      return countActionableProposals(catchUpData);
    }
    return undefined;
  }, [catchUpData]);
  pendingAttentionCountRef.current = unreadAttentionCount;

  const handleOpenCmdk = useCallback(
    (initialQuery?: string, initialMode?: CmdkPaletteMode) => {
      setMobileSpineOpen(false);
      setCmdkState({
        open: true,
        ...(initialQuery !== undefined ? { initialQuery } : {}),
        ...(initialMode !== undefined ? { initialMode } : {}),
      });
    },
    [],
  );

  const handleCloseCmdk = useCallback(() => {
    setCmdkState(CLOSED_CMDK_STATE);
  }, []);

  // Bridge the optional `ctx.shortcuts` `wikiwiz.openSearch` command into this mounted shell.
  // When invoked with no `initialQuery` while the palette is already open (e.g. pressing
  // `Cmd+Shift+K` twice on Electron Desktop where native shortcuts intercept before DOM `keydown`),
  // toggle the palette closed cleanly.
  useEffect(
    () =>
      subscribeSearchOpenRequest((initialQuery?: string) => {
        setMobileSpineOpen(false);
        setCmdkState((prev) =>
          prev.open && initialQuery === undefined
            ? CLOSED_CMDK_STATE
            : {
                open: true,
                initialMode: "search",
                ...(initialQuery !== undefined ? { initialQuery } : {}),
              },
        );
      }),
    [],
  );

  const openDocumentInReader = useCallback(
    (nodeId: string, proposalId?: string | null) => {
      setDraftModeActive(false);
      setActiveDraftSeed(null);
      setRebaseSession(null);
      setHomeEditorSession(null);
      setRecentChangesActive(false);
      setMobileSpineOpen(false);
      preMutationNodeRef.current.clear();
      setMutatedTargetIds((prev) => (prev.size === 0 ? prev : new Set<string>()));
      const matchingProposal =
        proposalId !== undefined
          ? proposalId
          : (catchUpData?.pendingProposals.find((item) => item.targetNodeId === nodeId)
              ?.proposalId ?? null);
      if (nodeId === HOME_NODE_ID) {
        updateShellState((prev) => ({
          ...prev,
          canvasMode: "read",
          spineTarget: PRIMER_SPINE_TARGET,
          activeView: "overview",
          selectedNodeId: null,
          selectedProposalId: matchingProposal,
          focalNodeId: null,
          agentInspectorOpen: false,
        }));
        return;
      }
      updateShellState((prev) => ({
        ...prev,
        canvasMode: "read",
        spineTarget: { kind: "doc", nodeId },
        activeView: "atlas",
        selectedNodeId: nodeId,
        selectedProposalId: matchingProposal,
        focalNodeId: nodeId,
        agentInspectorOpen: false,
      }));
    },
    [catchUpData, updateShellState],
  );

  const openPrimerHome = useCallback(() => {
    setDraftModeActive(false);
    setActiveDraftSeed(null);
    setRebaseSession(null);
    setHomeEditorSession(null);
    setRecentChangesActive(false);
    setMobileSpineOpen(false);
    updateShellState((prev) => ({
      ...prev,
      canvasMode: "read",
      spineTarget: PRIMER_SPINE_TARGET,
      activeView: "overview",
      selectedProposalId: null,
      agentInspectorOpen: false,
    }));
  }, [updateShellState]);

  const openCatchUpHome = useCallback(() => {
    setDraftModeActive(false);
    setActiveDraftSeed(null);
    setRebaseSession(null);
    setHomeEditorSession(null);
    setRecentChangesActive(false);
    setMobileSpineOpen(false);
    updateShellState((prev) => ({
      ...prev,
      canvasMode: "read",
      spineTarget: CATCHUP_SPINE_TARGET,
      activeView: "overview",
      selectedProposalId: null,
      agentInspectorOpen: false,
    }));
  }, [updateShellState]);

  const openRecentChangesView = useCallback(() => {
    setDraftModeActive(false);
    setActiveDraftSeed(null);
    setRebaseSession(null);
    setHomeEditorSession(null);
    setMobileSpineOpen(false);
    setRecentChangesActive(true);
    updateShellState((prev) => ({
      ...prev,
      canvasMode: "read",
      activeView: "inbox",
      agentInspectorOpen: false,
    }));
  }, [updateShellState]);

  const handleSelectSpineTarget = useCallback(
    (target: WikiWizSpineTarget) => {
      if (target.kind === "primer") {
        openPrimerHome();
        return;
      }
      if (target.kind === "catchup") {
        openCatchUpHome();
        return;
      }
      openDocumentInReader(target.nodeId);
    },
    [openCatchUpHome, openDocumentInReader, openPrimerHome],
  );

  const handleSpineWidthChange = useCallback(
    (nextWidthPx: number) => {
      updateShellState((prev) => ({
        ...prev,
        spineWidthPx: clampSpineWidthPx(nextWidthPx),
      }));
    },
    [updateShellState],
  );

  const handleExpandedChapterIdsChange = useCallback(
    (nextExpandedChapterIds: readonly string[]) => {
      updateShellState((prev) => ({
        ...prev,
        expandedChapterIds: normalizeExpandedIds(nextExpandedChapterIds),
      }));
    },
    [updateShellState],
  );

  const handleToggleChapterId = useCallback(
    (chapterId: string) => {
      updateShellState((prev) => ({
        ...prev,
        expandedChapterIds: toggleExpandedId(prev.expandedChapterIds ?? [], chapterId),
      }));
    },
    [updateShellState],
  );

  const handleExpandedTopicIdsChange = useCallback(
    (nextExpandedTopicIds: readonly string[]) => {
      updateShellState((prev) => ({
        ...prev,
        expandedTopicIds: normalizeExpandedIds(nextExpandedTopicIds),
      }));
    },
    [updateShellState],
  );

  const handleToggleTopicId = useCallback(
    (topicId: string) => {
      updateShellState((prev) => ({
        ...prev,
        expandedTopicIds: toggleExpandedId(prev.expandedTopicIds ?? [], topicId),
      }));
    },
    [updateShellState],
  );

  const handleSwitchCanvasMode = useCallback(
    (mode: WikiWizCanvasMode) => {
      if ((noWorkspaceActive || !workspaceInitialized) && mode === "flow") {
        return;
      }
      setMobileSpineOpen(false);
      setRebaseSession(null);
      setHomeEditorSession(null);
      setRecentChangesActive(false);
      updateShellState((prev) => {
        const currentTarget = prev.spineTarget ?? PRIMER_SPINE_TARGET;
        return {
          ...prev,
          canvasMode: mode,
          activeView:
            mode === "flow"
              ? "lineage"
              : currentTarget.kind === "doc"
                ? "atlas"
                : "overview",
          focalNodeId:
            mode === "flow" && currentTarget.kind === "doc"
              ? currentTarget.nodeId
              : prev.focalNodeId,
        };
      });
    },
    [noWorkspaceActive, updateShellState, workspaceInitialized],
  );

  const handleDraftFromScopes = useCallback(
    (seed?: WikiWizDraftSeed) => {
      triggerQuietPull();
      const normalizedSeed: WikiWizDraftSeed = seed ?? {
        scopes: [],
        suggestedType: "note",
      };
      setMobileSpineOpen(false);
      setActiveDraftSeed(normalizedSeed);
      setDraftModeActive(true);
      setRebaseSession(null);
      setHomeEditorSession(null);
      setRecentChangesActive(false);
      updateShellState((prev) => ({
        ...prev,
        canvasMode: "read",
        activeView: "atlas",
        ...(prev.spineTarget?.kind === "doc" ? {} : { selectedNodeId: null }),
        agentInspectorOpen: false,
      }));
    },
    [updateShellState],
  );

  const handleDraftSeedConsumed = useCallback(() => {
    setActiveDraftSeed(null);
  }, []);

  /**
   * `Edit against current doc` on a `stale-base` proposal (`D007`, `WOS-47` / `WOS-49`).
   *
   * Reads the **current** canonical node from `refs/heads/main` and opens `AtlasEditorPane` against
   * that text plus the outdated draft's plain-English summary as the rationale. The draft's
   * `proposedMarkdown` is deliberately never loaded, so an older Harvester draft can never be
   * re-certified over newer `nav_title`, `topic`, or prose edits.
   */
  const handleEditAgainstCurrentDoc = useCallback(
    async (handoff: RebaseEditorHandoff): Promise<void> => {
      triggerQuietPull();
      const params: NodeGetParams = {
        nodeId: handoff.targetNodeId,
        scopeMode: shellState.scopeMode,
        ...(shellState.workspacePath !== undefined
          ? { workspacePath: shellState.workspacePath }
          : {}),
      };
      try {
        const result = await rpcClient.getNode(params);
        if (!mountedRef.current) {
          return;
        }
        if (result.node === null) {
          setStatusNotice(t("rebaseLoadError"));
          return;
        }
        const existingNode = result.node;
        const rawKeepBoth = handoff.keepBothMarkdown;
        const initialCombinedMarkdown =
          typeof rawKeepBoth === "string" && rawKeepBoth.trim().length > 0
            ? rawKeepBoth
            : buildKeepBothFallbackMarkdown(
                existingNode.rawMarkdown,
                handoff.proposedMarkdown,
              );
        setStatusNotice(null);
        setMobileSpineOpen(false);
        setActiveDraftSeed(null);
        setDraftModeActive(false);
        setHomeEditorSession(null);
        setRecentChangesActive(false);
        setRebaseSession({
          existing: existingNode,
          handoff,
          initialCombinedMarkdown,
        });
        updateShellState((prev) => ({
          ...prev,
          canvasMode: "read",
          spineTarget: { kind: "doc", nodeId: existingNode.id },
          activeView: "atlas",
          selectedNodeId: existingNode.id,
          focalNodeId: existingNode.id,
          agentInspectorOpen: false,
        }));
      } catch (err) {
        if (!mountedRef.current) {
          return;
        }
        const detail = err instanceof WikiWizRpcClientError ? err.message : null;
        setStatusNotice(
          detail !== null && detail.trim().length > 0
            ? `${t("rebaseLoadError")} ${detail}`
            : t("rebaseLoadError"),
        );
      }
    },
    [rpcClient, shellState.scopeMode, shellState.workspacePath, t, updateShellState],
  );

  /**
   * `Home` -> `Edit` (`D009`, `WOS-59` / `WOS-60`): open `AtlasEditorPane` against the **current**
   * canonical `wiki/home.md` Markdown so the author never edits a stale copy.
   */
  const handleEditHomeNode = useCallback((homeNode: WikiNode) => {
    triggerQuietPull();
    setDraftModeActive(false);
    setActiveDraftSeed(null);
    setRebaseSession(null);
    setRecentChangesActive(false);
    setMobileSpineOpen(false);
    setHomeEditorSession({
      key: `home-edit-${homeNode.provenance.contentSha256}`,
      existing: homeNode,
      initialRawMarkdown: homeNode.rawMarkdown,
      initialRationale: null,
      initialNodeId: homeNode.id,
      initialTargetRelativePath: homeNode.provenance.relativePath,
    });
  }, []);

  /**
   * `✦ Draft Home from knowledge base` (`D009`, `home.bootstrap`): open `AtlasEditorPane`
   * pre-seeded with the bootstrapped draft so the author reviews and saves it through the normal
   * governed Markdown path (`D006`).
   */
  const handleHomeBootstrapDraftReady = useCallback(
    (result: HomeBootstrapResult) => {
      triggerQuietPull();
      setDraftModeActive(false);
      setActiveDraftSeed(null);
      setRebaseSession(null);
      setRecentChangesActive(false);
      setMobileSpineOpen(false);
      setHomeEditorSession({
        key: `home-bootstrap-${result.sourceNodeCount}-${result.synthesisMode}`,
        existing: null,
        initialRawMarkdown: result.draftMarkdown,
        initialRationale: t("homeBootstrapRationale", {
          count: result.sourceNodeCount,
        }),
        initialNodeId: result.targetNodeId ?? HOME_NODE_ID,
        initialTargetRelativePath: result.targetRelativePath ?? HOME_RELATIVE_PATH,
      });
    },
    [t],
  );

  const closeHomeEditor = useCallback(() => {
    setHomeEditorSession(null);
  }, []);

  /**
   * `D011` (`WOS-72` / `WOS-76`): guided onboarding just created `.wikiwiz/config.yaml`, so the
   * folder is no longer brownfield. Re-read `workspace.status` and the catalog, then land the owner
   * where the outcome actually is: `Inbox` when starter documents were staged for review (`D003`),
   * `Home` when they chose a zero-token empty vault.
   */
  const handleOnboardingCompleted = useCallback(
    async (result: OnboardingRunResult) => {
      await refreshWorkspaceStatus();
      try {
        const catalogRes = await rpcClient.listNodes({
          scopeMode: shellState.scopeMode,
          ...(shellState.workspacePath !== undefined
            ? { workspacePath: shellState.workspacePath }
            : {}),
          limit: 500,
        });
        if (mountedRef.current) {
          setCatalogItems(catalogRes.items);
        }
      } catch {
        // Calmly keep the previous catalog; the focus refresh retries on the next window focus.
      }
      if (result.stagedProposals.length > 0) {
        openCatchUpHome();
        return;
      }
      openPrimerHome();
    },
    [
      openCatchUpHome,
      openPrimerHome,
      refreshWorkspaceStatus,
      rpcClient,
      shellState.scopeMode,
      shellState.workspacePath,
    ],
  );

  const handleRunHarvesterFromCmdk = useCallback(async () => {
    const params =
      shellState.workspacePath !== undefined
        ? { workspacePath: shellState.workspacePath }
        : {};
    try {
      await callMetabolismRunNow(rpcClient, params);
    } finally {
      await refreshWorkspaceStatus();
    }
  }, [refreshWorkspaceStatus, rpcClient, shellState.workspacePath]);

  const handleHarvesterCompleted = useCallback(async () => {
    await refreshWorkspaceStatus();
  }, [refreshWorkspaceStatus]);

  const navigation: WikiWebNavigationActions = useMemo(
    () => ({
      openPrimer: openPrimerHome,
      openOverview: openCatchUpHome,
      openCatchUp: openCatchUpHome,
        openAtlas(nodeId) {
        setRecentChangesActive(false);
        if (nodeId) {
          openDocumentInReader(nodeId);
          return;
        }
        setDraftModeActive(true);
        updateShellState((prev) => ({
          ...prev,
          canvasMode: "read",
          activeView: "atlas",
          selectedNodeId: null,
          agentInspectorOpen: false,
        }));
      },
      openInbox(proposalId) {
        setDraftModeActive(false);
        setActiveDraftSeed(null);
        setRecentChangesActive(false);
        const matching = proposalId
          ? catchUpData?.pendingProposals.find((item) => item.proposalId === proposalId)
          : undefined;
        if (matching) {
          openDocumentInReader(matching.targetNodeId, matching.proposalId);
          return;
        }
        updateShellState((prev) => {
          const currentTarget = prev.spineTarget ?? CATCHUP_SPINE_TARGET;
          if (currentTarget.kind === "doc") {
            return {
              ...prev,
              canvasMode: "read",
              activeView: "atlas",
              selectedProposalId: proposalId ?? null,
              agentInspectorOpen: false,
            };
          }
          return {
            ...prev,
            canvasMode: "read",
            spineTarget: CATCHUP_SPINE_TARGET,
            activeView: "overview",
            selectedProposalId: proposalId ?? null,
            agentInspectorOpen: false,
          };
        });
        void refreshWorkspaceStatus();
      },
      openInlineReview(targetNodeId, proposalId) {
        openDocumentInReader(targetNodeId, proposalId ?? null);
      },
      openDraftFromScopes(seed) {
        handleDraftFromScopes(seed);
      },
      openRebaseFromStaleProposal(handoff) {
        void handleEditAgainstCurrentDoc(handoff);
      },
      openLineage(focalNodeId) {
        setMobileSpineOpen(false);
        setRecentChangesActive(false);
        updateShellState((prev) => ({
          ...prev,
          canvasMode: "flow",
          activeView: "lineage",
          agentInspectorOpen: false,
          ...(focalNodeId !== undefined ? { focalNodeId } : {}),
        }));
      },
      switchCanvasMode(mode) {
        handleSwitchCanvasMode(mode);
      },
      openCmdk(initialQuery, initialMode) {
        handleOpenCmdk(initialQuery, initialMode);
      },
      // `D009` / `WOS-60`: the `Agent view` slide-over drawer is retired. Legacy callers that
      // still ask for it land back on a clean stage instead of resurrecting the drawer.
      openLens() {
        updateShellState((prev) => ({
          ...prev,
          activeView: prev.activeView === "lens" ? "overview" : prev.activeView,
          agentInspectorOpen: false,
        }));
      },
      refreshWorkspaceStatus,
    }),
    [
      catchUpData,
      handleDraftFromScopes,
      handleEditAgainstCurrentDoc,
      handleOpenCmdk,
      handleSwitchCanvasMode,
      openCatchUpHome,
      openDocumentInReader,
      openPrimerHome,
      refreshWorkspaceStatus,
      updateShellState,
    ],
  );

  const showUndoToast = useCallback(
    (message: string, action: ShellUndoToastAction) => {
      undoToastSeqRef.current += 1;
      setUndoToast({
        id: undoToastSeqRef.current,
        status: "pending",
        message,
        action,
        busy: false,
        error: null,
      });
    },
    [],
  );

  const handleDismissUndoToast = useCallback(() => {
    setUndoToast(null);
  }, []);

  const openSettingsModal = useCallback((tab: WikiWizSettingsTabId = "connections") => {
    setSettingsInitialTab(tab);
    setHelpMenuOpen(false);
    setSettingsOpen(true);
  }, []);

  const handleToggleSettingsModal = useCallback(() => {
    setHelpMenuOpen(false);
    setSettingsOpen((prev) => !prev);
  }, []);

  const handleCloseSettingsModal = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const handleOpenPlannerSettings = useCallback(() => {
    openSettingsModal("planner");
  }, [openSettingsModal]);

  const handleOpenAiSettings = useCallback(() => {
    openSettingsModal("background-ai");
  }, [openSettingsModal]);

  const applyOptimisticVaultSwitch = useCallback(
    (targetPath: string) => {
      // Invalidate any in-flight refresh/poll from the previously active vault.
      refreshSeqRef.current += 1;
      catchUpSeqRef.current += 1;
      lastSeenProposalRevisionRef.current = null;
      revisionPollInFlightRef.current = false;
      proposalListCacheRef.current.clear();

      if (targetPath.length === 0) {
        return;
      }
      const targetSummary = availableWorkspaces.find(
        (ws) => ws.workspacePath === targetPath,
      );
      if (targetSummary) {
        setStatusResult((prev) =>
          prev
            ? {
                ...prev,
                noWorkspace: false,
                currentWorkspace: targetSummary,
              }
            : prev,
        );
      }
      const cached = vaultCacheRef.current.get(targetPath);
      if (cached) {
        setCatalogItems(cached.catalogItems);
        setCatalogLoading(false);
        setCatchUpData(cached.catchUpData);
        setCatchUpResolved(cached.catchUpResolved);
      } else {
        setCatalogItems([]);
        setCatalogLoading(true);
        setCatchUpData(null);
        setCatchUpResolved(false);
      }
    },
    [availableWorkspaces],
  );

  const handleWorkspacePathChange = useCallback(
    (nextPath: string) => {
      setPreviousWorkspaceToast(null);
      setDraftModeActive(false);
      setActiveDraftSeed(null);
      setRebaseSession(null);
      setHomeEditorSession(null);
      setRecentChangesActive(false);
      setExplicitNoWorkspace(false);
      setSettingsOpen(false);
      if (nextPath !== activeWorkspacePath) {
        applyOptimisticVaultSwitch(nextPath);
      }
      updateShellState((prev) => ({
        ...prev,
        workspacePath: nextPath || undefined,
        canvasMode: "read",
        spineTarget: PRIMER_SPINE_TARGET,
        activeView: "overview",
        selectedNodeId: null,
        selectedProposalId: null,
        focalNodeId: null,
      }));
    },
    [activeWorkspacePath, applyOptimisticVaultSwitch, updateShellState],
  );

  const handleJumpToWorkspace = useCallback(
    (workspacePath: string, nodeId?: string) => {
      const cleanPath = workspacePath.trim();
      if (cleanPath.length === 0) {
        if (nodeId) {
          openDocumentInReader(nodeId);
        }
        return;
      }
      setDraftModeActive(false);
      setActiveDraftSeed(null);
      setRebaseSession(null);
      setHomeEditorSession(null);
      setRecentChangesActive(false);
      setExplicitNoWorkspace(false);
      setMobileSpineOpen(false);
      setCmdkState(CLOSED_CMDK_STATE);
      if (cleanPath === activeWorkspacePath && nodeId) {
        openDocumentInReader(nodeId);
        return;
      }
      if (cleanPath !== activeWorkspacePath && activeWorkspacePath.length > 0) {
        setPreviousWorkspaceToast({
          workspacePath: activeWorkspacePath,
          name: resolveWorkspaceDisplayName(activeWorkspacePath, activeWorkspaceSummary),
        });
      }
      if (cleanPath !== activeWorkspacePath) {
        applyOptimisticVaultSwitch(cleanPath);
      }
      updateShellState((prev) => ({
        ...prev,
        workspacePath: cleanPath,
        canvasMode: "read",
        spineTarget: nodeId ? { kind: "doc", nodeId } : PRIMER_SPINE_TARGET,
        activeView: nodeId ? "atlas" : "overview",
        selectedNodeId: nodeId ?? null,
        selectedProposalId: null,
        focalNodeId: nodeId ?? null,
      }));
    },
    [
      activeWorkspacePath,
      activeWorkspaceSummary,
      applyOptimisticVaultSwitch,
      openDocumentInReader,
      updateShellState,
    ],
  );

  const handleToggleHelpMenu = useCallback(() => {
    setSettingsOpen(false);
    setHelpMenuOpen((prev) => !prev);
  }, []);

  const handleOpenHelpMenu = useCallback(() => {
    setSettingsOpen(false);
    setHelpMenuOpen(true);
  }, []);

  const handleCloseHelpMenu = useCallback(() => {
    setHelpMenuOpen(false);
  }, []);

  const handleSettingsUpdateChecked = useCallback((result: AppCheckUpdateResult) => {
    lastUpdateCheckAtRef.current = Date.now();
    lastUpdateCheckOutcomeRef.current =
      result.status === "offline" || result.status === "error" ? "error" : "success";
    setUpdateResult(result);
    if (result.status === "update-available") {
      setDismissedUpdateVersion(null);
      if (updatePhaseRef.current === "error") {
        setUpdatePhase("idle");
        setUpdateErrorMessage(null);
      }
    }
  }, []);

  const handleDismissUpdateBanner = useCallback(() => {
    const version = (
      updateApplyResult?.installedVersion ??
      updateResult?.latestVersion ??
      ""
    ).trim();
    setDismissedUpdateVersion(version.length > 0 ? version : "__dismissed__");
  }, [updateApplyResult?.installedVersion, updateResult?.latestVersion]);

  const handleApplyUpdate = useCallback(async () => {
    if (typeof rpcClient.applyUpdate !== "function") {
      setUpdateErrorMessage("Automatic update is not available in this build.");
      setUpdatePhase("error");
      return;
    }
    setDismissedUpdateVersion(null);
    setUpdatePhase("updating");
    setUpdateErrorMessage(null);
    try {
      const targetVersion =
        typeof updateResult?.latestVersion === "string" &&
        updateResult.latestVersion.trim().length > 0
          ? updateResult.latestVersion.trim()
          : undefined;
      const result = await rpcClient.applyUpdate(
        {
          ...(hostUpdateChannel !== undefined ? { hostChannel: hostUpdateChannel } : {}),
          ...(targetVersion !== undefined ? { targetVersion } : {}),
        },
        { timeoutMs: UPDATE_APPLY_RPC_TIMEOUT_MS } as unknown as Parameters<
          NonNullable<typeof rpcClient.applyUpdate>
        >[1],
      );
      if (!mountedRef.current) {
        return;
      }
      setUpdateApplyResult(result);
      if (result.applied) {
        setUpdatePhase(result.restartRequired ? "restart-required" : "idle");
        setUpdateErrorMessage(null);
      } else {
        setUpdateErrorMessage(
          result.error && result.error.trim().length > 0
            ? result.error.trim()
            : "Could not complete update.",
        );
        setUpdatePhase("error");
      }
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      setUpdateErrorMessage(err instanceof Error ? err.message : String(err));
      setUpdatePhase("error");
    }
  }, [rpcClient, hostUpdateChannel, updateResult?.latestVersion]);

  const currentUpdateBannerVersion = (
    updateApplyResult?.installedVersion ??
    updateResult?.latestVersion ??
    ""
  ).trim();
  const updateBannerDismissed =
    dismissedUpdateVersion !== null &&
    (dismissedUpdateVersion === "__dismissed__" ||
      (currentUpdateBannerVersion.length > 0 &&
        dismissedUpdateVersion === currentUpdateBannerVersion));

  const handleConnectionsUpdated = useCallback(
    (connections: readonly WorkspaceConnectionEdge[]) => {
      setStatusResult((prev) => {
        if (!prev) {
          return prev;
        }
        const currentPath = prev.currentWorkspace?.workspacePath;
        return {
          ...prev,
          currentWorkspace: prev.currentWorkspace
            ? { ...prev.currentWorkspace, connections }
            : prev.currentWorkspace,
          availableWorkspaces: prev.availableWorkspaces.map((ws) =>
            ws.workspacePath === currentPath ? { ...ws, connections } : ws,
          ),
        };
      });
      void refreshWorkspaceStatus();
    },
    [refreshWorkspaceStatus],
  );

  const handleStorageUpdated = useCallback(
    (nextStorage: StorageGetStatusResult) => {
      setStorageStatus(nextStorage);
      setStatusResult((prev) => {
        if (!prev) {
          return prev;
        }
        const nextConfig = {
          mode: nextStorage.mode,
          ...(nextStorage.inRepoHistoryMode !== undefined
            ? { inRepoHistoryMode: nextStorage.inRepoHistoryMode }
            : {}),
          ...(nextStorage.backup ? { backup: nextStorage.backup } : {}),
          ...(nextStorage.pendingGitInitChoice !== undefined
            ? { pendingGitInitChoice: nextStorage.pendingGitInitChoice }
            : {}),
        };
        return {
          ...prev,
          currentWorkspace: prev.currentWorkspace
            ? {
                ...prev.currentWorkspace,
                syncHealth: nextStorage.syncHealth,
                storageConfig: nextConfig,
              }
            : prev.currentWorkspace,
        };
      });
      void refreshWorkspaceStatus();
    },
    [refreshWorkspaceStatus],
  );

  const handleApprovalsUpdated = useCallback(
    (nextApprovals: ApprovalsGetSettingsResult) => {
      setStatusResult((prev) =>
        prev && prev.currentWorkspace
          ? {
              ...prev,
              currentWorkspace: {
                ...prev.currentWorkspace,
                approvals: nextApprovals.settings,
              },
            }
          : prev,
      );
      void refreshWorkspaceStatus();
    },
    [refreshWorkspaceStatus],
  );

  const handleGlobalAiUpdated = useCallback(
    (nextSettings: AiGlobalSettings) => {
      setGlobalAiSettings(nextSettings);
      if (workspaceInitialized && !noWorkspaceActive) {
        void refreshCatchUpOnly();
      }
    },
    [noWorkspaceActive, refreshCatchUpOnly, workspaceInitialized],
  );

  const handlePlanningConfigured = useCallback(
    (result: WorkspaceConfigurePlanningResult) => {
      setStatusResult((prev) =>
        prev
          ? {
              ...prev,
              currentWorkspace: result.workspace,
            }
          : prev,
      );
      void refreshWorkspaceStatus();
    },
    [refreshWorkspaceStatus],
  );

  const handleWorkspaceRegistered = useCallback(
    (result: WorkspaceRegisterResult) => {
      setSettingsOpen(false);
      setExplicitNoWorkspace(false);
      handleWorkspacePathChange(result.workspace.workspacePath);
      void refreshWorkspaceStatus();
    },
    [handleWorkspacePathChange, refreshWorkspaceStatus],
  );

  const handleWorkspaceRenamed = useCallback(
    (result: WorkspaceRenameResult) => {
      setStatusResult((prev) => {
        if (!prev) {
          return prev;
        }
        const matchPath = result.workspace.workspacePath;
        const updated = result.workspace;
        const matchesWorkspace = (ws: WorkspaceSummary): boolean =>
          matchPath.length > 0
            ? ws.workspacePath === matchPath
            : ws.workspaceId === result.workspaceId;
        return {
          ...prev,
          currentWorkspace:
            prev.currentWorkspace && matchesWorkspace(prev.currentWorkspace)
              ? updated
              : prev.currentWorkspace,
          availableWorkspaces: prev.availableWorkspaces.map((ws) =>
            matchesWorkspace(ws) ? updated : ws,
          ),
        };
      });
      void refreshWorkspaceStatus();
    },
    [refreshWorkspaceStatus],
  );

  const handleWorkspaceRemoved = useCallback(
    (result: WorkspaceUnregisterResult, removedWorkspace: WorkspaceSummary) => {
      const removedPath = removedWorkspace.workspacePath;
      const remaining = availableWorkspaces.filter((ws) => ws.workspacePath !== removedPath);
      const nextWorkspace = result.nextWorkspace ?? remaining[0] ?? null;

      if (nextWorkspace) {
        setExplicitNoWorkspace(false);
        setStatusResult((prev) =>
          prev
            ? {
                ...prev,
                currentWorkspace: nextWorkspace,
                availableWorkspaces: remaining,
              }
            : prev,
        );
        handleWorkspacePathChange(nextWorkspace.workspacePath);
        void refreshWorkspaceStatus();
      } else {
        setExplicitNoWorkspace(true);
        setStatusResult((prev) =>
          prev
            ? {
                ...prev,
                availableWorkspaces: [],
                initialized: false,
              }
            : prev,
        );
        setCatalogItems([]);
        setCatchUpData(null);
        setCatchUpResolved(true);
        updateShellState((prev) => ({
          ...prev,
          workspacePath: undefined,
          canvasMode: "read",
          spineTarget: PRIMER_SPINE_TARGET,
          activeView: "overview",
          selectedNodeId: null,
          selectedProposalId: null,
          focalNodeId: null,
        }));
      }

      showUndoToast(
        t("undoToastWorkspaceRemoved", {
          name: sanitizeChromeText(removedWorkspace.name),
        }),
        {
          kind: "workspace-remove",
          workspacePath: removedWorkspace.workspacePath,
          name: removedWorkspace.name,
          ...(removedWorkspace.siloId !== undefined ? { siloId: removedWorkspace.siloId } : {}),
          ...(removedWorkspace.collectionId !== undefined
            ? { collectionId: removedWorkspace.collectionId }
            : {}),
        },
      );
    },
    [
      availableWorkspaces,
      handleWorkspacePathChange,
      refreshWorkspaceStatus,
      showUndoToast,
      t,
      updateShellState,
    ],
  );

  const handleReconnectBackup = useCallback(
    async (_vaultSlug: string) => {
      if (
        storageStatus?.backup?.remoteUrl &&
        typeof rpcClient.configureStorage === "function"
      ) {
        try {
          const configured = await rpcClient.configureStorage({
            ...(activeWorkspacePath ? { workspacePath: activeWorkspacePath } : {}),
            mode: "managed-separate",
            backup: {
              ...storageStatus.backup,
              enabled: true,
              vaultSlug: _vaultSlug,
            },
          });
          handleStorageUpdated(configured.status);
          if (typeof rpcClient.syncStorageNow === "function") {
            const synced = await rpcClient.syncStorageNow({
              ...(activeWorkspacePath ? { workspacePath: activeWorkspacePath } : {}),
              pull: true,
              push: false,
            });
            handleStorageUpdated(synced.status);
          }
          return;
        } catch {
          // Fall through to Storage & backup settings so the user can inspect or adjust remote URL.
        }
      }
      openSettingsModal("storage");
    },
    [activeWorkspacePath, handleStorageUpdated, openSettingsModal, rpcClient, storageStatus],
  );

  const callHandoffAiAction = useCallback(
    async (params: AiHandoffActionParams): Promise<AiHandoffActionResult> => {
      const payload: AiHandoffActionParams = {
        ...params,
        ...(params.workspacePath === undefined && activeWorkspacePath.length > 0
          ? { workspacePath: activeWorkspacePath }
          : {}),
      };
      // Each triggering surface (Inbox inline tray, Cmd+K palette, Home onboarding) owns its own
      // explicit inline feedback; never leak a global shell `statusNotice` banner across views.
      return typeof rpcClient.handoffAiAction === "function"
        ? await rpcClient.handoffAiAction(payload)
        : ((await rpcClient.call(
            "ai.handoffAction" as never,
            payload as never,
          )) as AiHandoffActionResult);
    },
    [activeWorkspacePath, rpcClient],
  );

  const handleSweeperHandoff = useCallback(
    async (params: AiHandoffActionParams): Promise<AiHandoffActionResult> => {
      const payload: AiHandoffActionParams = {
        ...params,
        ...(params.workspacePath === undefined && activeWorkspacePath.length > 0
          ? { workspacePath: activeWorkspacePath }
          : {}),
      };
      return typeof rpcClient.handoffAiAction === "function"
        ? await rpcClient.handoffAiAction(payload)
        : ((await rpcClient.call(
            "ai.handoffAction" as never,
            payload as never,
          )) as AiHandoffActionResult);
    },
    [activeWorkspacePath, rpcClient],
  );

  const handleCmdkHandoffAction = useCallback(
    async (handoff: AiChatHandoffPayload): Promise<AiHandoffActionResult | void> => {
      // Never write to the clipboard silently; CmdkPalette exposes explicit Copy + View controls
      // whenever direct dispatch is unavailable or declines.
      return callHandoffAiAction({
        action: handoff.action,
        prompt: handoff.prompt,
        ...(handoff.workspacePath !== undefined ? { workspacePath: handoff.workspacePath } : {}),
        ...(handoff.skillName !== undefined ? { skillName: handoff.skillName } : {}),
        ...(handoff.contextMarkdown !== undefined
          ? { contextMarkdown: handoff.contextMarkdown }
          : {}),
        ...(handoff.citedNodeIds !== undefined ? { citedNodeIds: handoff.citedNodeIds } : {}),
        target: "new",
      });
    },
    [callHandoffAiAction],
  );

  const handleInboxDraftCombined = useCallback(
    async (
      item: InboxProposalItem,
      siblingConflictingItems?: readonly InboxProposalItem[],
    ): Promise<InboxCombineOutcome> => {
      const bundledMap = new Map<string, InboxProposalItem>();
      if (Array.isArray(siblingConflictingItems)) {
        for (const entry of siblingConflictingItems) {
          if (entry.proposal.targetNodeId === item.proposal.targetNodeId) {
            bundledMap.set(entry.proposal.proposalId, entry);
          }
        }
      }
      bundledMap.set(item.proposal.proposalId, item);
      const targets = [...bundledMap.values()];
      const proposalIds = targets.map((entry) => entry.proposal.proposalId);
      const targetNodeId = item.proposal.targetNodeId;
      const projectName = activeWorkspaceSummary?.name?.trim() || "this project";

      // 1. Background AI ready: run Plane A direct combine & auto-retire replaced conflicting drafts.
      if (planeAAvailable) {
        try {
          const aiParams = {
            ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
            proposalIds,
            targetNodeId,
          };
          const aiResult =
            typeof rpcClient.draftCombinedProposals === "function"
              ? await rpcClient.draftCombinedProposals(aiParams)
              : ((await rpcClient.call(
                  "proposals.draftCombined" as never,
                  aiParams as never,
                )) as {
                  readonly mode: "ai-combined" | "fallback";
                  readonly supersededProposalIds?: readonly string[];
                });
          if (aiResult && aiResult.mode === "ai-combined") {
            if (mountedRef.current) {
              proposalListCacheRef.current.clear();
              setProposalMutationNonce((prev) => prev + 1);
            }
            void refreshWorkspaceStatus();
            return {
              kind: "ai-combined",
              supersededCount: aiResult.supersededProposalIds?.length ?? proposalIds.length,
            };
          }
        } catch {
          // Fall through cleanly to chat session / manual merge-prompt fallback.
        }
      }

      // 2. Direct chat session or explicit manual merge-prompt tray (never stealth-copying).
      const targetTitle =
        item.currentTargetNode?.title ?? resolveNodeTitle(targetNodeId, catalogIndex);
      const currentBody = item.currentTargetNode?.rawMarkdown ?? "";
      const replacesArg = JSON.stringify(proposalIds);
      const prompt = [
        targets.length > 1
          ? `Combine the ${targets.length} conflicting pending drafts for "${targetTitle}" (${targetNodeId}) with the current document into a single coherent draft.`
          : `Combine the conflicting update for "${targetTitle}" (${targetNodeId}) with the current document into a single coherent draft.`,
        `Stage the result via proposals_submit on "${targetNodeId}" with replaces_proposal_ids: ${replacesArg} so the earlier conflicting ${targets.length > 1 ? "drafts retire" : "draft retires"} automatically.`,
      ].join("\n\n");

      const draftBlocks = targets.map((entry, idx) => {
        const heading =
          targets.length > 1
            ? `### Conflicting draft ${idx + 1} (${entry.proposal.proposalId})`
            : `### Proposed (${entry.proposal.proposalId})`;
        const note = entry.proposal.rationale ? `Rationale: ${entry.proposal.rationale}\n\n` : "";
        return `${heading}\n\n${note}${entry.proposal.proposedMarkdown ?? ""}`;
      });
      const contextMarkdown = [
        currentBody ? `### Current\n\n${currentBody}` : "",
        ...draftBlocks,
      ]
        .filter(Boolean)
        .join("\n\n");

      const fallbackPrompt = contextMarkdown.length > 0 ? `${prompt}\n\n${contextMarkdown}` : prompt;

      try {
        const result = await callHandoffAiAction({
          action: "combine-conflict",
          prompt,
          ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
          ...(contextMarkdown.length > 0 ? { contextMarkdown } : {}),
          citedNodeIds: [targetNodeId],
          target: "new",
        });
        if (result && result.dispatched === true && result.mode !== "clipboard-fallback") {
          return {
            kind: "chat-started",
            draftCount: targets.length,
            projectName,
          };
        }
        return {
          kind: "manual-prompt",
          copyablePrompt: result?.copyablePrompt?.trim() || fallbackPrompt,
          draftCount: targets.length,
          projectName,
        };
      } catch {
        return {
          kind: "manual-prompt",
          copyablePrompt: fallbackPrompt,
          draftCount: targets.length,
          projectName,
        };
      }
    },
    [
      activeWorkspacePath,
      activeWorkspaceSummary?.name,
      callHandoffAiAction,
      catalogIndex,
      planeAAvailable,
      refreshWorkspaceStatus,
      rpcClient,
    ],
  );

  const handleInboxRestoreSuperseded = useCallback(
    async (combinedProposalId: string): Promise<void> => {
      const params = {
        ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
        combinedProposalId,
        reviewer: WIKIWEB_INBOX_REVIEWER,
      };
      if (typeof rpcClient.restoreSupersededProposals === "function") {
        await rpcClient.restoreSupersededProposals(params);
      } else {
        await rpcClient.call("proposals.restoreSuperseded" as never, params as never);
      }
      if (mountedRef.current) {
        proposalListCacheRef.current.clear();
        setProposalMutationNonce((prev) => prev + 1);
      }
      void refreshWorkspaceStatus();
    },
    [activeWorkspacePath, refreshWorkspaceStatus, rpcClient],
  );

  const undoChangeById = useCallback(
    async (changeId: string, workspacePathOverride?: string): Promise<ChangesUndoResult> => {
      const targetPath = workspacePathOverride ?? activeWorkspacePath;
      const params = {
        ...(targetPath.length > 0 ? { workspacePath: targetPath } : {}),
        changeId,
      };
      const result =
        typeof rpcClient.undoChange === "function"
          ? await rpcClient.undoChange(params)
          : ((await rpcClient.call("changes.undo" as never, params as never)) as ChangesUndoResult);
      if (mountedRef.current) {
        proposalListCacheRef.current.clear();
        setProposalMutationNonce((prev) => prev + 1);
      }
      void refreshWorkspaceStatus();
      return result;
    },
    [activeWorkspacePath, refreshWorkspaceStatus, rpcClient],
  );

  const handleUndoToastUndo = useCallback(async () => {
    if (!undoToast || undoToast.busy || undoToast.status !== "pending") {
      return;
    }
    const toastSnapshot = undoToast;
    setUndoToast((prev) =>
      prev && prev.id === toastSnapshot.id ? { ...prev, busy: true, error: null } : prev,
    );
    try {
      if (toastSnapshot.action.kind === "workspace-remove") {
        if (typeof rpcClient.registerWorkspace !== "function") {
          throw new Error("Unavailable in this build");
        }
        const removedAction = toastSnapshot.action;
        const registered = await rpcClient.registerWorkspace({
          workspacePath: removedAction.workspacePath,
          name: removedAction.name,
          ...(removedAction.siloId !== undefined
            ? { siloId: removedAction.siloId }
            : {}),
          ...(removedAction.collectionId !== undefined
            ? { collectionId: removedAction.collectionId }
            : {}),
        });
        if (!mountedRef.current) {
          return;
        }
        setExplicitNoWorkspace(false);
        if (registered?.workspace) {
          setStatusResult((prev) => {
            if (!prev) {
              return prev;
            }
            const exists = prev.availableWorkspaces.some(
              (ws) => ws.workspacePath === registered.workspace.workspacePath,
            );
            return {
              ...prev,
              initialized: true,
              currentWorkspace: registered.workspace,
              availableWorkspaces: exists
                ? prev.availableWorkspaces
                : [...prev.availableWorkspaces, registered.workspace],
            };
          });
        }
        handleWorkspacePathChange(registered.workspace.workspacePath);
        void refreshWorkspaceStatus();
        setUndoToast((prev) =>
          prev && prev.id === toastSnapshot.id
            ? {
                ...prev,
                status: "restored",
                busy: false,
                error: null,
                message: t("undoToastRestoredWorkspace", {
                  name: sanitizeChromeText(removedAction.name),
                }),
              }
            : prev,
        );
        return;
      }

      const { changeId, workspacePath, fallbackNode } = toastSnapshot.action;
      if (changeId) {
        await undoChangeById(changeId, workspacePath);
      } else if (fallbackNode) {
        await rpcClient.saveAtlasNode({
          ...(workspacePath ? { workspacePath } : {}),
          mode: "auto-governed",
          operation: "patch-node",
          nodeId: fallbackNode.id,
          candidateNodeType: fallbackNode.type,
          candidateEpistemicStatus: fallbackNode.status,
          targetRelativePath: fallbackNode.provenance.relativePath,
          rawMarkdown: fallbackNode.rawMarkdown,
          rationale: "Undo recent edit",
        });
        if (mountedRef.current) {
          proposalListCacheRef.current.clear();
          setProposalMutationNonce((prev) => prev + 1);
        }
        void refreshWorkspaceStatus();
      }
      if (!mountedRef.current) {
        return;
      }
      setUndoToast((prev) =>
        prev && prev.id === toastSnapshot.id
          ? {
              ...prev,
              status: "restored",
              busy: false,
              error: null,
              message: t("undoToastRestored"),
            }
          : prev,
      );
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      const message = err instanceof Error && err.message.trim().length > 0 ? err.message.trim() : String(err);
      setUndoToast((prev) =>
        prev && prev.id === toastSnapshot.id
          ? {
              ...prev,
              busy: false,
              error: t("undoToastError", { message: sanitizeChromeText(message) }),
            }
          : prev,
      );
    }
  }, [handleWorkspacePathChange, refreshWorkspaceStatus, rpcClient, t, undoChangeById, undoToast]);

  const removeProposalsFromCatchUpOptimistically = useCallback(
    (removedIds: ReadonlySet<string>): void => {
      if (removedIds.size === 0) {
        return;
      }
      // Invalidate any stale in-flight `telemetry.catchUp` response so it cannot
      // momentarily restore the pre-approval sidebar badge count.
      catchUpSeqRef.current += 1;
      const prev = catchUpDataRef.current;
      if (prev === null) {
        return;
      }
      const prevPending = Array.isArray(prev.pendingProposals) ? prev.pendingProposals : [];
      const nextPending = prevPending.filter((entry) => !removedIds.has(entry.proposalId));
      const removedCount = prevPending.length - nextPending.length;
      if (removedCount === 0) {
        return;
      }
      const nextTargetIds = [...new Set(nextPending.map((entry) => entry.targetNodeId))];
      const nextAttention =
        typeof prev.attentionCount === "number"
          ? Math.max(0, prev.attentionCount - removedCount)
          : nextPending.length;
      const nextCatchUp: TelemetryCatchUpResult = {
        ...prev,
        pendingProposals: nextPending,
        pendingTargetNodeIds: nextTargetIds,
        attentionCount: nextAttention,
      };
      catchUpDataRef.current = nextCatchUp;
      pendingAttentionCountRef.current = countActionableProposals(nextCatchUp);
      setCatchUpData(nextCatchUp);
      const scopePath = activeWorkspacePathRef.current;
      if (scopePath.length > 0) {
        const prevCached = vaultCacheRef.current.get(scopePath);
        vaultCacheRef.current.set(scopePath, {
          catalogItems: prevCached?.catalogItems ?? catalogItemsRef.current,
          catchUpData: nextCatchUp,
          catchUpResolved: true,
        });
      }
    },
    [],
  );

  const syncProposalRevisionWatermark = useCallback((): void => {
    if (typeof rpcClient.getProposalsRevision !== "function") {
      return;
    }
    const scopePath = activeWorkspacePathRef.current;
    const scopeKey = `${shellState.scopeMode}:${scopePath}`;
    void rpcClient
      .getProposalsRevision({
        scopeMode: shellState.scopeMode,
        ...(scopePath.length > 0 ? { workspacePath: scopePath } : {}),
      })
      .then((res) => {
        if (
          mountedRef.current &&
          lastSeenRevisionScopeRef.current === scopeKey &&
          res &&
          typeof res.revision === "string"
        ) {
          lastSeenProposalRevisionRef.current = res.revision;
        }
      })
      .catch(() => {
        // Optional optimization: ignore hosts/mocks without `proposals.getRevision`.
      });
  }, [rpcClient, shellState.scopeMode]);

  const handleInboxApproveDirectly = useCallback(
    async (item: InboxProposalItem): Promise<void> => {
      triggerQuietPull();
      const rebaseStatus = (item as { readonly rebaseStatus?: string }).rebaseStatus;
      const isRebased = item.baseFreshness === "rebased" || rebaseStatus === "auto-rebased";
      const headSha =
        (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
        item.currentHeadSha256 ??
        null;
      const result = await rpcClient.reviewProposal({
        ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
        review: {
          proposalId: item.proposal.proposalId,
          decision: "accept",
          reviewer: WIKIWEB_INBOX_REVIEWER,
          approveDirectly: true,
          ...(isRebased ? { resolution: "rebased" as const, expectedHeadSha256: headSha } : {}),
        },
      });
      if (!mountedRef.current) {
        return;
      }
      removeProposalsFromCatchUpOptimistically(new Set([item.proposal.proposalId]));
      proposalListCacheRef.current.clear();
      setProposalMutationNonce((prev) => prev + 1);
      const changeId = result.changeId ?? result.approveReceipt?.changeId ?? null;
      const docTitle = sanitizeChromeText(
        item.currentTargetNode?.title ??
          resolveNodeTitle(item.proposal.targetNodeId, catalogIndex),
      );
      showUndoToast(
        t("undoToastProposalApproved", { title: docTitle }),
        {
          kind: "change",
          changeId,
          nodeId: item.proposal.targetNodeId,
          ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
        },
      );
      void refreshWorkspaceStatus();
      syncProposalRevisionWatermark();
    },
    [
      activeWorkspacePath,
      catalogIndex,
      refreshWorkspaceStatus,
      removeProposalsFromCatchUpOptimistically,
      rpcClient,
      showUndoToast,
      syncProposalRevisionWatermark,
      t,
    ],
  );

  const handleInboxApproveGroupAll = useCallback(
    async (group: InboxProposalGroup): Promise<void> => {
      triggerQuietPull();
      const approvedIds = new Set<string>();
      let lastChangeId: string | null = null;
      let lastTargetNodeId = group.targetNodeId;
      let lastItem: InboxProposalItem | null = null;
      try {
        for (const item of group.items) {
          const rebaseStatus = (item as { readonly rebaseStatus?: string }).rebaseStatus;
          const isRebased = item.baseFreshness === "rebased" || rebaseStatus === "auto-rebased";
          const headSha =
            (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
            item.currentHeadSha256 ??
            null;
          const result = await rpcClient.reviewProposal({
            ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
            review: {
              proposalId: item.proposal.proposalId,
              decision: "accept",
              reviewer: WIKIWEB_INBOX_REVIEWER,
              approveDirectly: true,
              ...(isRebased ? { resolution: "rebased" as const, expectedHeadSha256: headSha } : {}),
            },
          });
          approvedIds.add(item.proposal.proposalId);
          lastChangeId = result.changeId ?? result.approveReceipt?.changeId ?? lastChangeId;
          lastTargetNodeId = item.proposal.targetNodeId;
          lastItem = item;
        }
      } finally {
        if (mountedRef.current && approvedIds.size > 0) {
          removeProposalsFromCatchUpOptimistically(approvedIds);
          proposalListCacheRef.current.clear();
          setProposalMutationNonce((prev) => prev + 1);
          if (lastItem !== null) {
            const docTitle = sanitizeChromeText(
              lastItem.currentTargetNode?.title ??
                resolveNodeTitle(lastTargetNodeId, catalogIndex),
            );
            showUndoToast(
              t("undoToastProposalApproved", { title: docTitle }),
              {
                kind: "change",
                changeId: lastChangeId,
                nodeId: lastTargetNodeId,
                ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
              },
            );
          }
          void refreshWorkspaceStatus();
          syncProposalRevisionWatermark();
        }
      }
    },
    [
      activeWorkspacePath,
      catalogIndex,
      refreshWorkspaceStatus,
      removeProposalsFromCatchUpOptimistically,
      rpcClient,
      showUndoToast,
      syncProposalRevisionWatermark,
      t,
    ],
  );

  const handleInboxEditCombine = useCallback(
    (item: InboxProposalItem): Promise<void> => {
      const keepBoth = (item as { readonly keepBothMarkdown?: string | null }).keepBothMarkdown;
      const headSha =
        (item as { readonly headContentSha256?: string | null }).headContentSha256 ??
        item.currentHeadSha256 ??
        null;
      return handleEditAgainstCurrentDoc({
        proposalId: item.proposal.proposalId,
        targetNodeId: item.proposal.targetNodeId,
        plainSummary: item.proposal.rationale,
        rationale: item.proposal.rationale,
        proposedMarkdown: item.proposal.proposedMarkdown,
        ...(typeof keepBoth === "string" && keepBoth.trim().length > 0
          ? { keepBothMarkdown: keepBoth }
          : {}),
        ...(headSha !== null ? { expectedHeadSha256: headSha } : {}),
      });
    },
    [handleEditAgainstCurrentDoc],
  );

  const handleInboxQuickDismiss = useCallback(
    async (item: InboxProposalItem): Promise<void> => {
      await rpcClient.reviewProposal({
        ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
        review: {
          proposalId: item.proposal.proposalId,
          decision: "reject",
          reviewer: WIKIWEB_INBOX_REVIEWER,
          reason: INLINE_QUICK_DISMISS_REASON,
        },
      });
      if (!mountedRef.current) {
        return;
      }
      removeProposalsFromCatchUpOptimistically(new Set([item.proposal.proposalId]));
      proposalListCacheRef.current.clear();
      setProposalMutationNonce((prev) => prev + 1);
      void refreshWorkspaceStatus();
      syncProposalRevisionWatermark();
    },
    [
      activeWorkspacePath,
      refreshWorkspaceStatus,
      removeProposalsFromCatchUpOptimistically,
      rpcClient,
      syncProposalRevisionWatermark,
    ],
  );

  const handleInboxUndoChange = useCallback(
    async (changeId: string): Promise<void> => {
      await undoChangeById(changeId);
      setUndoToast((prev) =>
        prev && prev.action.kind === "change" && prev.action.changeId === changeId
          ? null
          : prev,
      );
    },
    [undoChangeById],
  );

  const handleRecentChangesUndo = useCallback(
    async (receipt: RecentChangeReceipt): Promise<ChangesUndoResult> => {
      const result = await undoChangeById(receipt.changeId);
      setUndoToast((prev) =>
        prev && prev.action.kind === "change" && prev.action.changeId === receipt.changeId
          ? null
          : prev,
      );
      return result;
    },
    [undoChangeById],
  );

  const handleRecentChangesAskNextTime = useCallback(
    async (
      category: ApprovalCategory,
      receipt: RecentChangeReceipt,
    ): Promise<ChangesAskNextTimeResult> => {
      const params = {
        ...(activeWorkspacePath.length > 0 ? { workspacePath: activeWorkspacePath } : {}),
        category,
        changeId: receipt.changeId,
        action: "inbox" as const,
      };
      const result =
        typeof rpcClient.askNextTime === "function"
          ? await rpcClient.askNextTime(params)
          : ((await rpcClient.call(
              "changes.askNextTime" as never,
              params as never,
            )) as ChangesAskNextTimeResult);
      if (mountedRef.current && result?.settings) {
        setStatusResult((prev) =>
          prev && prev.currentWorkspace
            ? {
                ...prev,
                currentWorkspace: {
                  ...prev.currentWorkspace,
                  approvals: result.settings,
                },
              }
            : prev,
        );
      }
      return result;
    },
    [activeWorkspacePath, rpcClient],
  );

  const handleSelectInboxProposal = useCallback(
    (proposalId: string | null) => {
      updateShellState((prev) => ({
        ...prev,
        selectedProposalId: proposalId,
      }));
    },
    [updateShellState],
  );

  const handleSelectNode = useCallback(
    (nodeId: string | null) => {
      if (nodeId === null) {
        updateShellState((prev) => ({
          ...prev,
          selectedNodeId: null,
        }));
        return;
      }
      setDraftModeActive(false);
      setRebaseSession(null);
      setHomeEditorSession(null);
      setRecentChangesActive(false);
      updateShellState((prev) => ({
        ...prev,
        spineTarget: { kind: "doc", nodeId },
        activeView: "atlas",
        selectedNodeId: nodeId,
        focalNodeId: nodeId,
      }));
    },
    [updateShellState],
  );

  const handleSelectFocalNode = useCallback(
    (focalNodeId: string | null) => {
      updateShellState((prev) => ({
        ...prev,
        focalNodeId,
      }));
    },
    [updateShellState],
  );

  const handleInlineProposalMutated = useCallback(
    (event: InlineProposalMutationEvent) => {
      setProposalMutationNonce((prev) => prev + 1);
      if (event.action === "undo") {
        setUndoToast((prev) =>
          prev && prev.action.kind === "change" && prev.action.nodeId === event.targetNodeId
            ? null
            : prev,
        );
      }
      setMutatedTargetIds((prev) => {
        if (prev.has(event.targetNodeId)) {
          return prev;
        }
        const next = new Set(prev);
        next.add(event.targetNodeId);
        return next;
      });
    },
    [],
  );

  const catalogIndexRef = useRef(catalogIndex);
  catalogIndexRef.current = catalogIndex;
  const showUndoToastRef = useRef(showUndoToast);
  showUndoToastRef.current = showUndoToast;
  const translateRef = useRef(t);
  translateRef.current = t;

  const shellRpc = useMemo<WikiWizRpcClient>(() => {
    return {
      ...rpcClient,
      call: rpcClient.call.bind(rpcClient),
      workspaceStatus: rpcClient.workspaceStatus.bind(rpcClient),
      listNodes: rpcClient.listNodes.bind(rpcClient),
      getNode: rpcClient.getNode.bind(rpcClient),
      getGraphImpact: rpcClient.getGraphImpact.bind(rpcClient),
      compileContext: rpcClient.compileContext.bind(rpcClient),
      ...(hostCopyText !== undefined
        ? {
            async copyText(params) {
              try {
                const copied = (await hostCopyText(params.text)) === true;
                return copied
                  ? { copied: true, method: "custom" as const }
                  : { copied: false, method: "unavailable" as const };
              } catch {
                return { copied: false, method: "unavailable" as const };
              }
            },
          }
        : {}),
      async listProposals(params, options) {
        const res = await rpcClient.listProposals(params, options);
        const items = Array.isArray(res?.items) ? res.items : [];
        const countsByStatus = res?.countsByStatus ?? {
          pending: items.filter((entry) => entry.proposal.status === "pending").length,
          accepted: items.filter((entry) => entry.proposal.status === "accepted").length,
          edited: items.filter((entry) => entry.proposal.status === "edited").length,
          rejected: items.filter((entry) => entry.proposal.status === "rejected").length,
        };
        return {
          ...res,
          items,
          countsByStatus,
        };
      },
      async saveAtlasNode(params, options) {
        const res = await rpcClient.saveAtlasNode(params, options);
        if (mountedRef.current && res.outcome === "saved-direct") {
          const maybeChangeId = (res as unknown as { readonly changeId?: unknown }).changeId;
          let resolvedChangeId = typeof maybeChangeId === "string" ? maybeChangeId : null;
          if (resolvedChangeId === null && typeof rpcClient.listRecentChanges === "function") {
            try {
              const recent = await rpcClient.listRecentChanges({
                ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
                nodeId: res.node.id,
                limit: 3,
              });
              const matching = Array.isArray(recent?.items)
                ? recent.items.find((entry) => entry.nodeId === res.node.id && !entry.undoneAt)
                : undefined;
              if (matching) {
                resolvedChangeId = matching.changeId;
              }
            } catch {
              // Optional lookup; ignore when recent changes RPC is unmocked.
            }
          }
          if (mountedRef.current) {
            showUndoToastRef.current(
              translateRef.current("undoToastDirectEditSaved", {
                title: sanitizeChromeText(res.node.title),
              }),
              {
                kind: "change",
                changeId: resolvedChangeId,
                nodeId: res.node.id,
                ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
              },
            );
          }
        } else if (
          mountedRef.current &&
          res.outcome === "staged-proposal" &&
          (res as unknown as { readonly routingTier?: unknown }).routingTier === "auto-saved"
        ) {
          const maybeChangeId = (res as unknown as { readonly changeId?: unknown }).changeId;
          const resolvedChangeId = typeof maybeChangeId === "string" ? maybeChangeId : null;
          const targetId =
            typeof res.proposal?.targetNodeId === "string" ? res.proposal.targetNodeId : params.nodeId;
          const title = targetId
            ? sanitizeChromeText(resolveNodeTitle(targetId, catalogIndexRef.current))
            : translateRef.current("activeWorkspaceFallback");
          showUndoToastRef.current(translateRef.current("undoToastAutoSaved", { title }), {
            kind: "change",
            changeId: resolvedChangeId,
            ...(targetId ? { nodeId: targetId } : {}),
            ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
          });
        }
        return res;
      },
      async submitProposal(params, options) {
        const res = await rpcClient.submitProposal(params, options);
        if (mountedRef.current && res.routingTier === "auto-saved") {
          const targetId =
            typeof res.proposal?.targetNodeId === "string"
              ? res.proposal.targetNodeId
              : typeof (params as unknown as { readonly targetNodeId?: unknown }).targetNodeId === "string"
                ? (params as unknown as { readonly targetNodeId: string }).targetNodeId
                : "";
          const title = targetId
            ? sanitizeChromeText(resolveNodeTitle(targetId, catalogIndexRef.current))
            : translateRef.current("activeWorkspaceFallback");
          showUndoToastRef.current(translateRef.current("undoToastAutoSaved", { title }), {
            kind: "change",
            changeId: res.changeId ?? null,
            ...(targetId ? { nodeId: targetId } : {}),
            ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
          });
        }
        return res;
      },
      async reviewProposal(params, options) {
        if (params.review.decision !== "reject") {
          triggerQuietPullRef.current();
        }
        const res = await rpcClient.reviewProposal(params, options);
        if (mountedRef.current && params.review.decision !== "reject") {
          const changeId = res.changeId ?? res.approveReceipt?.changeId ?? null;
          const targetId =
            typeof res.proposal?.targetNodeId === "string" ? res.proposal.targetNodeId : "";
          const title = targetId
            ? sanitizeChromeText(resolveNodeTitle(targetId, catalogIndexRef.current))
            : translateRef.current("breadcrumbPrimer");
          showUndoToastRef.current(translateRef.current("undoToastProposalApproved", { title }), {
            kind: "change",
            changeId,
            ...(targetId ? { nodeId: targetId } : {}),
            ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
          });
        }
        return res;
      },
    };
  }, [rpcClient, hostCopyText]);

  const inlineProposalsRpc = useMemo<WikiWizRpcClient>(() => {
    proposalListCacheRef.current.clear();
    return {
      ...shellRpc,
      listProposals(params, options) {
        if (options?.signal) {
          return shellRpc.listProposals(params, options);
        }
        const cacheKey = JSON.stringify({
          nonce: proposalMutationNonceRef.current,
          params: params ?? {},
        });
        const existing = proposalListCacheRef.current.get(cacheKey);
        if (existing) {
          return existing;
        }
        const pending = shellRpc.listProposals(params, options).catch((err) => {
          proposalListCacheRef.current.delete(cacheKey);
          throw err;
        });
        proposalListCacheRef.current.set(cacheKey, pending);
        return pending;
      },
    };
  }, [shellRpc]);

  /**
   * `WOS-38` -> `WOS-39` handoff: the inline hunk editor slot renders the visual
   * `<WysiwygBodyEditor />` with byte-preserved frontmatter + `# H1` instead of a raw Markdown
   * textarea (`D006`, `P-WOS-29`, `WOS-40`).
   */
  const renderDraftEditorSlot = useCallback(
    (slotProps: WysiwygDraftMarkdownEditorSlotProps): ReactNode => (
      <InlineProposalWysiwygSlot {...slotProps} />
    ),
    [],
  );

  const renderInlineProposals = useCallback(
    (node: WikiNode, sectionAnchorId?: string | null): ReactNode => {
      const isSyntheticDraft =
        node.provenance.contentSha256.length === 0 && node.rawMarkdown.length === 0;
      const hasKnownProposalForNode =
        shellState.selectedProposalId !== null ||
        pendingTargetSet.has(node.id) ||
        mutatedTargetIds.has(node.id) ||
        (!catchUpResolved && (activeWorkspaceSummary?.pendingProposalCount ?? 0) > 0);

      if (isSyntheticDraft && !hasKnownProposalForNode && catchUpResolved) {
        return null;
      }

      if (!isSyntheticDraft && !mutatedTargetIds.has(node.id)) {
        preMutationNodeRef.current.set(node.id, node);
      }
      const baselineCurrentNode = isSyntheticDraft
        ? null
        : (preMutationNodeRef.current.get(node.id) ?? node);

      const shouldQueryPendingProposals = isSyntheticDraft || hasKnownProposalForNode;
      const slotKey =
        sectionAnchorId === undefined
          ? `${node.id}:all`
          : `${node.id}:${sectionAnchorId ?? "top"}`;

      return (
        <InlineDocumentProposals
          key={slotKey}
          rpc={inlineProposalsRpc}
          scope={activeScope}
          targetNodeId={node.id}
          currentNode={baselineCurrentNode}
          {...(shouldQueryPendingProposals ? {} : { initialProposals: [] })}
          focusedProposalId={shellState.selectedProposalId}
          {...(sectionAnchorId !== undefined ? { sectionAnchorId } : {})}
          renderDraftEditor={renderDraftEditorSlot}
          catalogIndex={catalogIndex}
          catalogItems={catalogItems}
          locale={activeLocale}
          t={t}
          navigation={navigation}
          onProposalMutated={handleInlineProposalMutated}
          onEditAgainstCurrentDoc={handleEditAgainstCurrentDoc}
          {...(supportsCodingAgentHandoff || planeBAvailable === true
            ? { onDraftCombined: handleInboxDraftCombined }
            : {})}
          onSelectNode={(nextNodeId) => openDocumentInReader(nextNodeId)}
        />
      );
    },
    [
      activeLocale,
      activeScope,
      activeWorkspaceSummary?.pendingProposalCount,
      catalogIndex,
      catalogItems,
      catchUpResolved,
      handleEditAgainstCurrentDoc,
      handleInboxDraftCombined,
      handleInlineProposalMutated,
      inlineProposalsRpc,
      mutatedTargetIds,
      navigation,
      openDocumentInReader,
      pendingTargetSet,
      planeBAvailable,
      renderDraftEditorSlot,
      shellState.selectedProposalId,
      supportsCodingAgentHandoff,
      t,
    ],
  );

  const handleShellKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented) {
        return;
      }
      const key = typeof event.key === "string" ? event.key : "";
      if (isSearchShortcutEvent(event)) {
        event.preventDefault?.();
        setCmdkState((prev) => (prev.open ? CLOSED_CMDK_STATE : { open: true }));
        return;
      }
      if (key === "Escape") {
        if (cmdkState.open) {
          event.preventDefault?.();
          setCmdkState(CLOSED_CMDK_STATE);
          return;
        }
        if (mobileSpineOpen) {
          event.preventDefault?.();
          setMobileSpineOpen(false);
        }
      }
    },
    [cmdkState.open, mobileSpineOpen],
  );

  const breadcrumb = useMemo((): {
    readonly chapterLabel: string | null;
    readonly documentLabel: string;
  } => {
    if (recentChangesActive) {
      return {
        chapterLabel: null,
        documentLabel: t("breadcrumbRecentChanges"),
      };
    }
    if (draftModeActive && effectiveSpineTarget.kind !== "doc") {
      return {
        chapterLabel: null,
        documentLabel: t("breadcrumbDraft"),
      };
    }
    if (effectiveSpineTarget.kind === "primer") {
      return {
        chapterLabel: null,
        documentLabel: t("breadcrumbPrimer"),
      };
    }
    if (effectiveSpineTarget.kind === "catchup") {
      return {
        chapterLabel: null,
        documentLabel: t("breadcrumbCatchUp"),
      };
    }

    const nodeId = effectiveSpineTarget.nodeId;
    const catalogItem = catalogIndex.get(nodeId);
    if (catalogItem) {
      const chapterId = spineChapterForNode(catalogItem);
      return {
        chapterLabel: t(CHAPTER_LOCALE_KEYS[chapterId]),
        documentLabel: sanitizeChromeText(resolveNodeTitle(nodeId, catalogIndex)),
      };
    }

    const pendingDraft = catchUpData?.pendingProposals.find(
      (item) => item.targetNodeId === nodeId,
    );
    if (pendingDraft) {
      const chapterId = spineChapterForNodeType(pendingDraft.candidateNodeType);
      return {
        chapterLabel: t(CHAPTER_LOCALE_KEYS[chapterId]),
        documentLabel: resolveProposalDisplayTitle(pendingDraft, catalogIndex),
      };
    }

    return {
      chapterLabel: t("chapterWorkingNotes"),
      documentLabel: sanitizeChromeText(resolveNodeTitle(nodeId, catalogIndex)),
    };
  }, [
    catchUpData,
    catalogIndex,
    draftModeActive,
    effectiveSpineTarget,
    recentChangesActive,
    t,
  ]);

  // Full-stage editors own the whole `Read` stage: while `Edit against current doc` or the `Home`
  // WYSIWYG handoff is open, the reader, `Home`, `Inbox`, and `Recent changes` stages all stay unmounted.
  const rebaseStageActive = rebaseSession !== null;
  const homeEditorStageActive = homeEditorSession !== null;
  const editorStageActive = rebaseStageActive || homeEditorStageActive;
  const showAtlasReader =
    !editorStageActive &&
    !recentChangesActive &&
    (effectiveSpineTarget.kind === "doc" || draftModeActive);
  const showHomeStage =
    effectiveCanvasMode === "read" &&
    !editorStageActive &&
    !recentChangesActive &&
    !showAtlasReader &&
    effectiveSpineTarget.kind === "primer";
  const showCatchUpStage =
    effectiveCanvasMode === "read" &&
    !editorStageActive &&
    !recentChangesActive &&
    !showAtlasReader &&
    !showHomeStage;
  const effectiveDocNodeId =
    effectiveSpineTarget.kind === "doc"
      ? effectiveSpineTarget.nodeId
      : shellState.selectedNodeId;
  const stageBoundaryResetKey = rebaseSession
    ? `rebase:${rebaseSession.handoff.proposalId}`
    : homeEditorSession
      ? `home-editor:${homeEditorSession.key}`
      : recentChangesActive
        ? "recent-changes"
        : draftModeActive
          ? "draft"
          : effectiveCanvasMode === "flow"
            ? `flow:${shellState.focalNodeId ?? ""}`
            : effectiveSpineTarget.kind === "doc"
              ? `doc:${effectiveSpineTarget.nodeId}`
              : effectiveSpineTarget.kind;

  const handleStageErrorReturnHome = useCallback(() => {
    resetPersistedSpineTargetToHome(undefined, shellStorageKey);
    openPrimerHome();
  }, [openPrimerHome, shellStorageKey]);

  // Imperative focus intents (`D013`). Keyed off `nonce` so identical repeat requests still apply.
  const appliedFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focusRequest) {
      return;
    }
    if (appliedFocusNonceRef.current === focusRequest.nonce) {
      return;
    }
    appliedFocusNonceRef.current = focusRequest.nonce;
    if (focusRequest.canvasMode && focusRequest.canvasMode !== effectiveCanvasMode) {
      handleSwitchCanvasMode(focusRequest.canvasMode);
    }
    handleSelectSpineTarget(focusRequest.target);
  }, [
    focusRequest,
    effectiveCanvasMode,
    handleSwitchCanvasMode,
    handleSelectSpineTarget,
  ]);

  // Cold-boot neutral canvas: all hooks above run unconditionally
  // (`hooks-after-early-returns-bypass-naive-vnode-harness`), and until the first
  // `workspace.status` settles we hold a background-matched shell instead of flashing `HomeView`.
  if (statusResult === null && !explicitNoWorkspace && statusNotice === null) {
    return (
      <div
        ref={shellRootRef}
        className="ww-shell ww-shell-booting"
        data-wikiweb-shell="true"
        data-wikiwiz-shell="true"
        data-shell-booting="true"
        data-locale={activeLocale}
        data-ww-compact={compactViewport ? "true" : "false"}
        data-ww-surface={hostSurface}
        aria-busy="true"
        style={{
          "--wikiwiz-spine-width": `${effectiveSpineWidthPx}px`,
          "--ww-header-height": `${headerHeightPx}px`,
          ...(frameClearanceTop !== undefined
            ? { "--dsh-frame-top-clearance": `${frameClearanceTop}px` }
            : {}),
          ...(frameClearanceLeading !== undefined
            ? { "--dsh-frame-leading-clearance": `${frameClearanceLeading}px` }
            : {}),
        }}
        onKeyDown={handleShellKeyDown}
      />
    );
  }

  return (
    <div
      ref={shellRootRef}
      className="ww-shell"
      data-wikiweb-shell="true"
      data-wikiwiz-shell="true"
      data-locale={activeLocale}
      data-active-canvas-mode={effectiveCanvasMode}
      data-ww-compact={compactViewport ? "true" : "false"}
      data-ww-narrow-flow={narrowFlowLabel ? "true" : "false"}
      data-ww-surface={hostSurface}
      style={{
        "--wikiwiz-spine-width": `${effectiveSpineWidthPx}px`,
        "--ww-header-height": `${headerHeightPx}px`,
        ...(frameClearanceTop !== undefined
          ? { "--dsh-frame-top-clearance": `${frameClearanceTop}px` }
          : {}),
        ...(frameClearanceLeading !== undefined
          ? { "--dsh-frame-leading-clearance": `${frameClearanceLeading}px` }
          : {}),
      }}
      onKeyDown={handleShellKeyDown}
    >
      {mobileSpineOpen ? (
        <div
          key="spine-backdrop"
          className="ww-spine-backdrop"
          data-spine-backdrop="true"
          aria-hidden="true"
          onClick={() => setMobileSpineOpen(false)}
        />
      ) : null}

      <div
        key="spine-shell"
        id="ww-spine-container"
        className="ww-spine-shell"
        data-wikiwiz-spine-shell="true"
        data-mobile-open={mobileSpineOpen ? "true" : "false"}
        data-spine-width-px={effectiveSpineWidthPx}
        style={{ "--wikiwiz-spine-width": `${effectiveSpineWidthPx}px` }}
      >
        <div
          key="spine-drag-clearance"
          className="ww-spine-drag-clearance"
          data-window-drag=""
          aria-hidden="true"
        />
        {mobileSpineOpen ? (
          <div key="spine-mobile-bar" className="ww-spine-mobile-bar">
            <button
              type="button"
              className="ww-btn ww-no-drag"
              data-action="close-mobile-spine"
              onClick={() => setMobileSpineOpen(false)}
            >
              {t("closeMobileSpine")}
            </button>
          </div>
        ) : null}
        <WikiWizSpine
          key="spine-view"
          rpc={rpcClient}
          scope={activeScope}
          activeTarget={effectiveSpineTarget}
          onSelectTarget={handleSelectSpineTarget}
          onOpenCmdk={handleOpenCmdk}
          projectSwitcher={
            !compactViewport ? (
              <div
                className="ww-spine-project-switcher"
                data-wikiweb-workspace-switcher="true"
              >
                <WorkspaceSwitcherControls
                  t={t}
                  rpc={rpcClient}
                  workspaces={noWorkspaceActive ? [] : availableWorkspaces}
                  activeWorkspacePath={activeWorkspacePath}
                  compact={false}
                  {...(discoveredFolders !== undefined ? { discoveredFolders } : {})}
                  {...(supportsNativePicker !== undefined ? { supportsNativePicker } : {})}
                  onSelectWorkspace={handleWorkspacePathChange}
                  onWorkspaceRegistered={handleWorkspaceRegistered}
                  onWorkspaceRenamed={handleWorkspaceRenamed}
                  onWorkspaceRemoved={handleWorkspaceRemoved}
                />
              </div>
            ) : null
          }
          onSelectRecentChanges={openRecentChangesView}
          recentChangesActive={recentChangesActive}
          onOpenAiSettings={handleOpenAiSettings}
          globalAiSettings={globalAiSettings}
          {...(codingAgentHandoffMode !== undefined ? { codingAgentHandoffMode } : {})}
          {...(hostCopyText !== undefined ? { copyText: hostCopyText } : {})}
          {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
          onHandoffSweeper={handleSweeperHandoff}
          catalogItems={catalogItems}
          catchUpData={catchUpData}
          {...(unreadAttentionCount !== undefined ? { unreadAttentionCount } : {})}
          onHarvesterCompleted={handleHarvesterCompleted}
          spineWidthPx={effectiveSpineWidthPx}
          onSpineWidthChange={handleSpineWidthChange}
          expandedChapterIds={
            shellState.expandedChapterIds ?? SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS
          }
          onToggleChapterId={handleToggleChapterId}
          onExpandedChapterIdsChange={handleExpandedChapterIdsChange}
          expandedTopicIds={shellState.expandedTopicIds ?? []}
          onToggleTopicId={handleToggleTopicId}
          onExpandedTopicIdsChange={handleExpandedTopicIdsChange}
          locale={activeLocale}
          t={t}
        />
      </div>

      <div key="stage-shell" className="ww-stage" data-wikiwiz-stage="true">
        <header key="stage-header" ref={headerRef} className="ww-header" data-window-drag="">
          <div className="ww-header-bar">
            <div className="ww-stage-leading">
              <button
                key="spine-toggle-btn"
                type="button"
                className="ww-btn ww-spine-toggle-btn ww-no-drag"
                data-action="toggle-mobile-spine"
                aria-label={mobileSpineOpen ? t("closeMobileSpine") : t("toggleMobileSpine")}
                title={mobileSpineOpen ? t("closeMobileSpine") : t("toggleMobileSpine")}
                aria-expanded={mobileSpineOpen}
                aria-controls="ww-spine-container"
                onClick={() => setMobileSpineOpen((prev) => !prev)}
              >
                <span className="ww-spine-toggle-icon" aria-hidden="true">
                  ◧
                </span>
              </button>

              {compactViewport && !noWorkspaceActive ? (
                <div
                  key="compact-switcher"
                  className="ww-header-project-switcher ww-no-drag"
                  data-wikiweb-compact-switcher="true"
                >
                  <WorkspaceSwitcherControls
                    t={t}
                    rpc={rpcClient}
                    workspaces={noWorkspaceActive ? [] : availableWorkspaces}
                    activeWorkspacePath={activeWorkspacePath}
                    compact={true}
                    {...(discoveredFolders !== undefined ? { discoveredFolders } : {})}
                    {...(supportsNativePicker !== undefined ? { supportsNativePicker } : {})}
                    onSelectWorkspace={handleWorkspacePathChange}
                    onWorkspaceRegistered={handleWorkspaceRegistered}
                    onWorkspaceRenamed={handleWorkspaceRenamed}
                    onWorkspaceRemoved={handleWorkspaceRemoved}
                  />
                </div>
              ) : null}

              <nav
                key="stage-breadcrumb"
                className="ww-breadcrumb"
                aria-label={t("breadcrumbLabel")}
                data-stage-breadcrumb="true"
              >
                {breadcrumb.chapterLabel !== null ? (
                  <>
                    <span
                      className="ww-breadcrumb-chapter"
                      data-breadcrumb-chapter="true"
                    >
                      {breadcrumb.chapterLabel}
                    </span>
                    <span className="ww-breadcrumb-sep" aria-hidden="true">
                      /
                    </span>
                    <span
                      className="ww-breadcrumb-current"
                      data-breadcrumb-title="true"
                    >
                      {breadcrumb.documentLabel}
                    </span>
                  </>
                ) : (
                  <span
                    className="ww-breadcrumb-current"
                    data-breadcrumb-title="true"
                  >
                    {breadcrumb.documentLabel}
                  </span>
                )}
              </nav>
            </div>

            <div
              className="ww-segmented ww-stage-mode-switch ww-no-drag"
              role="group"
              aria-label={t("canvasModeLabel")}
              data-wikiwiz-mode-switch="true"
            >
              <button
                type="button"
                className="ww-segmented-btn"
                data-canvas-mode="read"
                data-active={effectiveCanvasMode === "read" ? "true" : "false"}
                aria-pressed={effectiveCanvasMode === "read"}
                onClick={() => handleSwitchCanvasMode("read")}
              >
                {t("modeRead")}
              </button>
              <button
                type="button"
                className="ww-segmented-btn"
                data-canvas-mode="flow"
                data-active={effectiveCanvasMode === "flow" ? "true" : "false"}
                aria-pressed={effectiveCanvasMode === "flow"}
                disabled={noWorkspaceActive || !workspaceInitialized}
                onClick={() => handleSwitchCanvasMode("flow")}
              >
                {narrowFlowLabel ? t("modeSystemFlowCompact") : t("modeSystemFlow")}
              </button>
            </div>

            <div className="ww-toolbar ww-no-drag">
              {syncPausedVisible ? (
                <SyncPausedPill
                  key="sync-paused"
                  t={t}
                  onClick={() => openSettingsModal("storage")}
                />
              ) : null}

              {connectedCount > 0 ? (
                <ConnectedProjectsChip
                  key="connected-chip"
                  t={t}
                  count={connectedCount}
                  tooltip={connectionIndicator.tooltip}
                  onClick={() => openSettingsModal("connections")}
                />
              ) : null}

              <SettingsTriggerButton
                key="settings-trigger"
                open={settingsOpen}
                t={t}
                onToggle={handleToggleSettingsModal}
              />

              <div key="help-anchor" className="ww-help-anchor" data-wikiweb-help-anchor="true">
                <HelpMenuButton
                  open={helpMenuOpen}
                  t={t}
                  onToggle={handleToggleHelpMenu}
                />
                {helpMenuOpen ? (
                  <HelpMenuPopover
                    key="help-popover"
                    open
                    t={t}
                    locale={activeLocale}
                    updateResult={updateResult}
                    onOpenUpdates={() => openSettingsModal("updates")}
                    {...(openExternalUrl !== undefined ? { openExternalUrl } : {})}
                    onClose={handleCloseHelpMenu}
                  />
                ) : null}
              </div>

              {hostSurface === "sidebar" && typeof onExpandToFullPanel === "function" ? (
                <button
                  key="expand-to-full-panel"
                  type="button"
                  className={compactViewport ? "ww-btn ww-btn-ghost ww-expand-icon-btn" : "ww-btn"}
                  data-action="expand-to-full-panel"
                  aria-label={t("expandToFullPanel")}
                  title={t("expandToFullPanel")}
                  onClick={() => onExpandToFullPanel(shellState.spineTarget)}
                >
                  {compactViewport ? (
                    <span aria-hidden="true">⤢</span>
                  ) : (
                    t("expandToFullPanel")
                  )}
                </button>
              ) : null}
            </div>
          </div>
        </header>

        <UpdateBanner
          key="update-banner"
          result={updateResult}
          dismissed={updateBannerDismissed}
          phase={updatePhase}
          applyResult={updateApplyResult}
          errorMessage={updateErrorMessage}
          compact={compactViewport}
          t={t}
          onDismiss={handleDismissUpdateBanner}
          onApplyUpdate={handleApplyUpdate}
          {...(reloadHostWindow !== undefined ? { onReloadHostWindow: reloadHostWindow } : {})}
          {...(openExtensionsView !== undefined ? { onOpenExtensionsView: openExtensionsView } : {})}
          {...(openExternalUrl !== undefined ? { openExternalUrl } : {})}
          {...(hostCopyText !== undefined ? { copyText: hostCopyText } : {})}
          {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
        />

        {statusNotice ? (
          <div
            key="status-banner"
            className="ww-status-banner"
            role="status"
            data-wikiweb-status-banner="true"
          >
            <span>{statusNotice}</span>
          </div>
        ) : null}

        <main
          key="stage-main"
          id={`ww-stage-${effectiveCanvasMode}`}
          className="ww-viewport"
          data-wikiwiz-viewport={effectiveCanvasMode}
        >
          <WikiWizErrorBoundary
            boundaryId="stage"
            resetKey={stageBoundaryResetKey}
            title={t("stageErrorTitle")}
            description={t("stageErrorDescription")}
            returnHomeLabel={t("stageErrorReturnHome")}
            retryLabel={t("stageErrorRetry")}
            onReturnHome={handleStageErrorReturnHome}
          >
          {effectiveCanvasMode === "flow" ? (
            <LineageView
              key="stage-flow"
              rpc={rpcClient}
              scope={activeScope}
              locale={activeLocale}
              t={t}
              navigation={navigation}
              catalogItems={catalogItems}
              catalogIndex={catalogIndex}
              focalNodeId={shellState.focalNodeId}
              onSelectFocalNode={handleSelectFocalNode}
              onJumpToWorkspace={handleJumpToWorkspace}
            />
          ) : null}

          {effectiveCanvasMode === "read" && recentChangesActive ? (
            <RecentChangesView
              key="stage-recent-changes"
              rpc={rpcClient}
              scope={activeScope}
              locale={activeLocale}
              t={t}
              navigation={navigation}
              catalogIndex={catalogIndex}
              onOpenInbox={openCatchUpHome}
              onOpenDocument={(nodeId) => openDocumentInReader(nodeId)}
              onUndoChange={handleRecentChangesUndo}
              onAskNextTime={handleRecentChangesAskNextTime}
            />
          ) : null}

          {effectiveCanvasMode === "read" && rebaseSession !== null ? (
            <section
              className="ww-atlas"
              data-wikiweb-view="atlas"
              data-wikiwiz-rebase-editor="true"
              aria-label={t("rebaseEditorLabel")}
            >
              <div
                className="ww-atlas-layout"
                data-catalog="hidden"
                data-spine="hidden"
                data-editing="true"
              >
                <AtlasEditorPane
                  key={`rebase-${rebaseSession.handoff.proposalId}`}
                  t={t}
                  rpc={{
                    ...shellRpc,
                    saveAtlasNode: async (saveParams) => {
                      const expectedHead =
                        rebaseSession.handoff.expectedHeadSha256 ??
                        rebaseSession.existing.provenance.contentSha256;
                      await shellRpc.reviewProposal({
                        ...(activeWorkspacePath.length > 0
                          ? { workspacePath: activeWorkspacePath }
                          : {}),
                        review: {
                          proposalId: rebaseSession.handoff.proposalId,
                          decision: "edit-and-ratify",
                          reviewer: WIKIWEB_INBOX_REVIEWER,
                          editedMarkdown: saveParams.rawMarkdown,
                          ...(saveParams.rationale !== undefined &&
                          saveParams.rationale.trim().length > 0
                            ? { reason: saveParams.rationale.trim() }
                            : {}),
                          expectedHeadSha256: expectedHead,
                          resolution: "manual-combine",
                        },
                      });
                      proposalListCacheRef.current.clear();
                      setProposalMutationNonce((prev) => prev + 1);
                      return {
                        outcome: "saved-direct",
                        governanceZone: "autonomous-agent",
                        node: {
                          ...rebaseSession.existing,
                          rawMarkdown: saveParams.rawMarkdown,
                        },
                      };
                    },
                  }}
                  scope={activeScope}
                  existing={rebaseSession.existing}
                  catalogIndex={catalogIndex}
                  initialRawMarkdown={rebaseSession.initialCombinedMarkdown}
                  initialRationale={buildRebaseRationaleNote(rebaseSession.handoff, t)}
                  onSelectNode={(nodeId) => {
                    setRebaseSession(null);
                    setHomeEditorSession(null);
                    openDocumentInReader(nodeId);
                  }}
                  onCancel={() => setRebaseSession(null)}
                  onSavedDirect={(savedNodeId) => {
                    setRebaseSession(null);
                    setHomeEditorSession(null);
                    void refreshWorkspaceStatus();
                    openDocumentInReader(savedNodeId);
                  }}
                  onOpenInbox={(proposalId, targetNodeId) => {
                    const resolvedTargetId =
                      targetNodeId ?? rebaseSession.existing.id;
                    setRebaseSession(null);
                    setHomeEditorSession(null);
                    if (navigation.openInlineReview) {
                      navigation.openInlineReview(resolvedTargetId, proposalId);
                      return;
                    }
                    navigation.openInbox(proposalId);
                  }}
                />
              </div>
            </section>
          ) : null}

          {effectiveCanvasMode === "read" && homeEditorSession !== null ? (
            <section
              className="ww-atlas"
              data-wikiweb-view="atlas"
              data-wikiwiz-home-editor="true"
              aria-label={t("homeEditorLabel")}
            >
              <div
                className="ww-atlas-layout"
                data-catalog="hidden"
                data-spine="hidden"
                data-editing="true"
              >
                <AtlasEditorPane
                  key={homeEditorSession.key}
                  t={t}
                  rpc={shellRpc}
                  scope={activeScope}
                  existing={homeEditorSession.existing}
                  catalogIndex={catalogIndex}
                  initialRawMarkdown={homeEditorSession.initialRawMarkdown}
                  initialRationale={homeEditorSession.initialRationale}
                  initialNodeId={homeEditorSession.initialNodeId}
                  initialTargetRelativePath={homeEditorSession.initialTargetRelativePath}
                  onSelectNode={(nodeId) => {
                    setHomeEditorSession(null);
                    openDocumentInReader(nodeId);
                  }}
                  onCancel={closeHomeEditor}
                  onSavedDirect={(savedNodeId) => {
                    setHomeEditorSession(null);
                    void refreshWorkspaceStatus();
                    openDocumentInReader(savedNodeId);
                  }}
                  onOpenInbox={(proposalId, targetNodeId) => {
                    const resolvedTargetId = targetNodeId ?? HOME_NODE_ID;
                    setHomeEditorSession(null);
                    proposalListCacheRef.current.clear();
                    setProposalMutationNonce((prev) => prev + 1);
                    void refreshWorkspaceStatus();
                    if (navigation.openInlineReview) {
                      navigation.openInlineReview(resolvedTargetId, proposalId);
                      return;
                    }
                    navigation.openInbox(proposalId);
                  }}
                />
              </div>
            </section>
          ) : null}

          {effectiveCanvasMode === "read" && showAtlasReader ? (
            <AtlasView
              key={draftModeActive ? "stage-atlas-draft" : "stage-atlas"}
              rpc={shellRpc}
              scope={activeScope}
              locale={activeLocale}
              t={t}
              navigation={navigation}
              catalogItems={catalogItems}
              catalogIndex={catalogIndex}
              selectedNodeId={effectiveDocNodeId}
              onSelectNode={handleSelectNode}
              hideCatalogPane={true}
              {...(planeBAvailable !== undefined ? { planeBAvailable } : {})}
              renderInlineProposals={renderInlineProposals}
              renderDraftEditor={renderDraftEditorSlot}
              draftSeed={activeDraftSeed}
              onDraftSeedConsumed={handleDraftSeedConsumed}
              externalRefreshNonce={proposalMutationNonce}
              onJumpToWorkspace={handleJumpToWorkspace}
            />
          ) : null}

          {effectiveCanvasMode === "read" && showHomeStage ? (
            <HomeView
              key="stage-home"
              rpc={shellRpc}
              scope={activeScope}
              locale={activeLocale}
              t={t}
              navigation={navigation}
              catalogItems={catalogItems}
              catalogIndex={catalogIndex}
              catalogLoading={catalogLoading || !catchUpResolved}
              catchUpData={catchUpData}
              unreadCatchUpCount={countActionableProposals(catchUpData)}
              externalRefreshNonce={proposalMutationNonce}
              onEditHomeNode={handleEditHomeNode}
              renderInlineProposals={renderInlineProposals}
              onBootstrapDraftReady={handleHomeBootstrapDraftReady}
              workspaceInitialized={workspaceInitialized}
              noWorkspaceActive={noWorkspaceActive}
              {...(discoveredFolders !== undefined ? { discoveredFolders } : {})}
              {...(supportsNativePicker !== undefined ? { supportsNativePicker } : {})}
              onWorkspaceRegistered={handleWorkspaceRegistered}
              onOpenAiSettings={handleOpenAiSettings}
              globalAiSettings={globalAiSettings}
              onHandoffAction={callHandoffAiAction}
              supportsCodingAgentHandoff={supportsCodingAgentHandoff}
              {...(codingAgentHandoffMode !== undefined ? { codingAgentHandoffMode } : {})}
              {...(hostCopyText !== undefined ? { copyText: hostCopyText } : {})}
              {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
              onReconnectBackup={handleReconnectBackup}
              onOnboardingCompleted={handleOnboardingCompleted}
              onOpenCatchUp={openCatchUpHome}
              onSelectDocument={(nodeId) => openDocumentInReader(nodeId)}
              onOpenPlannerSettings={handleOpenPlannerSettings}
              onOpenHelp={handleOpenHelpMenu}
              onJumpToWorkspace={handleJumpToWorkspace}
            />
          ) : null}

          {effectiveCanvasMode === "read" && showCatchUpStage ? (
            <InboxView
              key="stage-inbox"
              rpc={shellRpc}
              scope={activeScope}
              locale={activeLocale}
              t={t}
              navigation={navigation}
              catalogItems={catalogItems}
              catalogIndex={catalogIndex}
              selectedProposalId={shellState.selectedProposalId}
              onSelectProposal={handleSelectInboxProposal}
              onOpenRecentChanges={openRecentChangesView}
              onApproveDirectly={handleInboxApproveDirectly}
              onApproveGroupAll={handleInboxApproveGroupAll}
              onQuickDismiss={handleInboxQuickDismiss}
              onEditCombine={handleInboxEditCombine}
              onRestoreSuperseded={handleInboxRestoreSuperseded}
              onUndoChange={handleInboxUndoChange}
              externalRefreshNonce={proposalMutationNonce}
              suppressInlineStatusNotice={true}
              combineMode={inboxCombineMode}
              {...(hostCopyText !== undefined ? { copyText: hostCopyText } : {})}
              {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
              {...(planeAAvailable || supportsCodingAgentHandoff || planeBAvailable === true
                ? { onDraftCombined: handleInboxDraftCombined }
                : {})}
            />
          ) : null}
          </WikiWizErrorBoundary>
        </main>
      </div>

      <SettingsModal
        key="settings-modal"
        open={settingsOpen}
        t={t}
        locale={activeLocale}
        rpc={boundaryRpc}
        workspace={activeWorkspaceSummary}
        workspaces={availableWorkspaces}
        initialTab={settingsInitialTab}
        compact={compactViewport}
        {...(viewportWidthPx !== undefined ? { viewportWidthPx } : {})}
        hostChannel={hostUpdateChannel}
        {...(storageStatus !== null ? { initialStorageStatus: storageStatus } : {})}
        {...(globalAiSettings !== null ? { initialGlobalAiSettings: globalAiSettings } : {})}
        {...(updateResult !== null ? { initialUpdateResult: updateResult } : {})}
        {...(openExternalUrl !== undefined ? { openExternalUrl } : {})}
        onClose={handleCloseSettingsModal}
        onConnectionsUpdated={handleConnectionsUpdated}
        onStorageUpdated={handleStorageUpdated}
        onApprovalsUpdated={handleApprovalsUpdated}
        onPlanningConfigured={handlePlanningConfigured}
        onGlobalAiUpdated={handleGlobalAiUpdated}
        onUpdateChecked={handleSettingsUpdateChecked}
        updatePhase={updatePhase}
        updateApplyResult={updateApplyResult}
        updateErrorMessage={updateErrorMessage}
        onApplyUpdate={handleApplyUpdate}
        {...(reloadHostWindow !== undefined ? { onReloadHostWindow: reloadHostWindow } : {})}
        {...(openExtensionsView !== undefined ? { onOpenExtensionsView: openExtensionsView } : {})}
        {...(hostCopyText !== undefined ? { copyText: hostCopyText } : {})}
        {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
      />

      {previousWorkspaceToast !== null ? (
        <div
          key="back-workspace-toast"
          className="ww-undo-toast ww-back-workspace-toast"
          role="status"
          aria-live="polite"
          data-wikiwiz-back-toast="true"
        >
          <div className="ww-undo-toast-actions">
            <button
              type="button"
              className="ww-undo-toast-btn"
              data-wikiwiz-back-action="true"
              onClick={() => {
                const targetPath = previousWorkspaceToast.workspacePath;
                setPreviousWorkspaceToast(null);
                handleWorkspacePathChange(targetPath);
              }}
            >
              {`← ${t("backToPreviousWorkspace", { name: previousWorkspaceToast.name })}`}
            </button>
          </div>
          <button
            type="button"
            className="ww-undo-toast-close"
            data-wikiwiz-back-dismiss="true"
            aria-label={t("undoToastDismiss")}
            onClick={() => setPreviousWorkspaceToast(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      {undoToast !== null ? (
        <UndoToastBar
          key="undo-toast"
          toast={undoToast}
          t={t}
          onUndo={() => {
            void handleUndoToastUndo();
          }}
          onDismiss={handleDismissUndoToast}
        />
      ) : null}

      {cmdkState.open ? (
        <CmdkPalette
          key="cmdk-palette"
          open={true}
          onClose={handleCloseCmdk}
          rpc={rpcClient}
          scope={activeScope}
          catalogItems={catalogItems}
          catalogIndex={catalogIndex}
          locale={activeLocale}
          t={t}
          {...(cmdkState.initialQuery !== undefined
            ? { initialQuery: cmdkState.initialQuery }
            : {})}
          {...(cmdkState.initialMode !== undefined
            ? { initialMode: cmdkState.initialMode }
            : {})}
          onSelectDocument={(nodeId) => openDocumentInReader(nodeId)}
          onSelectPrimer={openPrimerHome}
          onSwitchCanvasMode={handleSwitchCanvasMode}
          onCreateScratchNote={handleDraftFromScopes}
          onRunHarvesterNow={handleRunHarvesterFromCmdk}
          onJumpToWorkspace={handleJumpToWorkspace}
          onHandoffAction={handleCmdkHandoffAction}
          {...(codingAgentHandoffMode !== undefined ? { codingAgentHandoffMode } : {})}
          {...(activeWorkspaceSummary?.name !== undefined
            ? { projectName: activeWorkspaceSummary.name }
            : {})}
          {...(hostCopyText !== undefined ? { copyText: hostCopyText } : {})}
          {...(preferHostCopyFirst ? { preferHostCopyFirst: true } : {})}
        />
      ) : null}
    </div>
  );
}
