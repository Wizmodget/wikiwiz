/**
 * Governed Narrative `Home`, Storage-First `PrimerOnboardingView` & `ZeroProjectWelcomeView`
 * (`src/client/views/primer/home.tsx`, `D009`, `D018`, `D022`, `D023`, `WOS-59`, `WOS-142`).
 *
 * Renders canonical `wiki/home.md` (`id: home`) as one quiet `68ch` reading column, or:
 * - `ZeroProjectWelcomeView` when no project folder is active (`D022` §3), surfacing host-open
 *   folders (`Open in this window`) and native OS `Add project` folder picker (manual path entry
 *   appears only on remote/headless hosts without a native picker).
 * - `PrimerOnboardingView` when `workspaceInitialized === false` (`D018`, `D022` §4, `D023`):
 *   - Editable humanized folder-basename default (ignoring `package.json`),
 *   - Explicit two-mode storage radio cards (`Keep separate from project files` vs.
 *     `Save inside the project folder`) on both empty and existing folders,
 *   - `CustomDropdown` starter-draft model selector defaulting to the best available model
 *     (zero native select elements),
 *   - Collapsed optional task-tracker disclosure (`onboarding_task_tracker_collapsed_by_default`),
 *   - 1-click `"Draft with your coding agent"` handoff on closed-API editors (`D023`),
 *   - Zero redundant middot summary footers (`ui_forbids_redundant_summary_footers: true`).
 *
 * Guardrails:
 * - Styled exclusively with `--dsw-alias-*`, `--dsh-*`, and `--ww-*` tokens through ref-counted
 *   `mountHomeViewStyles` (zero outer-scope side effects).
 * - Zero `node:*` built-ins, zero em dashes, zero native select elements.
 * - Every hook is declared unconditionally before any early return
 *   (`hooks-after-early-returns-bypass-naive-vnode-harness`).
 */

import { type JSX, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HOME_NODE_ID, HOME_RELATIVE_PATH } from "../../contracts.js";
import type {
  AiGlobalSettings,
  AiHandoffActionParams,
  AiHandoffActionResult,
  DiscoveredOpenFolder,
  HomeBootstrapResult,
  InRepoHistoryMode,
  OnboardingInitializeParams,
  OnboardingPreviewResult,
  OnboardingRunMode,
  OnboardingRunResult,
  StorageMode,
  WikiNode,
  WikiWizRpcClient,
  WikiWizTranslateFn,
  WorkspaceRegisterResult,
} from "../../contracts.js";
import type { HomeViewProps, NodeTitleIndex, WikiWebActiveScope } from "../../contracts.js";
import {
  applyPlanningPreset,
  buildWorkspacePlanningConfig,
  CertificationBadge,
  createPlanningDraft,
  CustomDropdown,
  type CustomDropdownOption,
  DeliveryBadge,
  extractHumanThesis,
  formatNodeTypeLabel,
  isImeComposingEvent,
  resolveNodeTitle,
  RichMarkdownArticle,
  type PlanningDraft,
} from "../../design-system/index.js";
import { copyTextToClipboard, type HostCopyTextFn } from "../../design-system/clipboard.js";
import { createPrimerTranslator, type PrimerTranslateFn } from "./locales.js";
import {
  countOnboardingCommits,
  humanizeFolderBasename,
  resolveOnboardingAvailableStarterModels,
  resolveOnboardingDefaultStarterModelId,
  resolveOnboardingEditableProjectName,
  resolveOnboardingModelDisclosure,
  resolveOnboardingProjectName,
  resolvePrimerUnreadCount,
  shouldAutoStartEmptyOnboarding,
  summarizeOnboardingSources,
} from "./model.js";
import { mountHomeViewStyles } from "./styles.js";

const HOME_PEEK_CLOSE_MS = 180;

type OnboardingPlannerPreset = "linear" | "github-issues" | "jira" | "custom";

const ONBOARDING_PLANNER_PRESETS: readonly {
  readonly id: OnboardingPlannerPreset;
  readonly labelKey: string;
}[] = [
  { id: "linear", labelKey: "onboardingPlannerPresetLinear" },
  { id: "github-issues", labelKey: "onboardingPlannerPresetGithub" },
  { id: "jira", labelKey: "onboardingPlannerPresetJira" },
  { id: "custom", labelKey: "onboardingPlannerPresetCustom" },
] as const;

/** Locale key per discovered-source kind for the onboarding chips (`D011`). */
const ONBOARDING_SOURCE_LABEL_KEYS = {
  readme: "onboardingSourceReadme",
  "agent-guide": "onboardingSourceAgentGuide",
  doc: "onboardingSourceDoc",
  adr: "onboardingSourceAdr",
  manifest: "onboardingSourceManifest",
} as const;

export interface ZeroProjectWelcomeViewProps {
  readonly rpc: WikiWizRpcClient;
  readonly locale?: string;
  readonly t?: WikiWizTranslateFn;
  readonly discoveredFolders?: readonly DiscoveredOpenFolder[];
  readonly supportsNativePicker?: boolean;
  readonly onFolderSelected?: (
    folderPath: string,
    displayName?: string | null,
  ) => void | Promise<void>;
  readonly onWorkspaceRegistered?: (result: WorkspaceRegisterResult) => void | Promise<void>;
  readonly onOpenHelp?: () => void;
}

export interface ActiveHandoffSession {
  readonly projectName: string;
  readonly storageMode: StorageMode;
  readonly mode: "direct-chat" | "clipboard-prompt";
  readonly hostLabel: string;
  readonly copyablePrompt: string;
  readonly copiedToClipboard: boolean;
}

export interface PrimerOnboardingViewProps {
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly locale?: string;
  readonly t?: WikiWizTranslateFn;
  readonly onOnboardingCompleted?: (result: OnboardingRunResult) => void | Promise<void>;
  readonly onOpenAiSettings?: () => void;
  readonly onHandoffAction?: (
    params: AiHandoffActionParams,
  ) => void | Promise<AiHandoffActionResult | void>;
  readonly globalAiSettings?: AiGlobalSettings | null;
  readonly supportsCodingAgentHandoff?: boolean;
  readonly codingAgentHandoffMode?: "direct-chat" | "clipboard-prompt";
  readonly copyText?: HostCopyTextFn;
  readonly preferHostCopyFirst?: boolean;
  readonly onHandoffInitiated?: (session: ActiveHandoffSession) => void;
  readonly onReconnectBackup?: (vaultSlug: string) => void | Promise<void>;
}

export interface HomeViewExtendedProps extends HomeViewProps {
  /** Optional callback to open Project Settings directly to the Short-term planner tab (`D016`, `WOS-117`). */
  readonly onOpenPlannerSettings?: () => void;
  /** Optional callback to open the plain-English `?` Help menu (`D016`, `WOS-117`). */
  readonly onOpenHelp?: () => void;
  /** Optional flag rendering the zero-project welcome screen when no workspace is active (`D022`). */
  readonly noWorkspaceActive?: boolean;
  /** Optional pre-discovered host-open folders for zero-project welcome (`D022`). */
  readonly discoveredFolders?: readonly DiscoveredOpenFolder[];
  /** Optional override for native OS folder picker support (`D022`). */
  readonly supportsNativePicker?: boolean;
  /** Optional callback when zero-project welcome registers or opens a folder (`D022`). */
  readonly onWorkspaceRegistered?: (result: WorkspaceRegisterResult) => void | Promise<void>;
  /** Optional callback to open `Settings -> Background AI` (`D022` / `D023`). */
  readonly onOpenAiSettings?: () => void;
  /** Optional global AI settings for closed-API handoff detection (`D023`). */
  readonly globalAiSettings?: AiGlobalSettings | null;
  /** Optional closed-API coding-agent handoff callback (`D023`). */
  readonly onHandoffAction?: (
    params: AiHandoffActionParams,
  ) => void | Promise<AiHandoffActionResult | void>;
  /** Optional cross-vault jump handler (`D021` §3; wired from `WikiWebShell` in `WOS-159`). */
  readonly onJumpToWorkspace?: (workspacePath: string, nodeId?: string) => void;
  /** Optional explicit flag enabling closed-API coding-agent handoff (`D023`). */
  readonly supportsCodingAgentHandoff?: boolean;
  /** Optional Plane A coding-agent handoff delivery mode (`D023` §1, `WOS-182`). */
  readonly codingAgentHandoffMode?: "direct-chat" | "clipboard-prompt";
  /** Optional host-native or host-RPC clipboard writer (`WOS-212`). */
  readonly copyText?: HostCopyTextFn;
  /** Prefer `copyText` ahead of browser Clipboard APIs (e.g. VS Code Webviews). */
  readonly preferHostCopyFirst?: boolean;
  /** Optional callback to reconnect a matched backup (`D018` / `D022`). */
  readonly onReconnectBackup?: (vaultSlug: string) => void | Promise<void>;
}

type HomeNodeState =
  | { readonly status: "loading" }
  | { readonly status: "missing" }
  | { readonly status: "ready"; readonly node: WikiNode }
  | { readonly status: "error" };

type HomeBootstrapState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "error" };

type OnboardingPreviewState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly preview: OnboardingPreviewResult }
  | { readonly status: "error" };

type OnboardingRunState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly mode: OnboardingRunMode }
  | { readonly status: "error"; readonly mode: OnboardingRunMode };

interface HomeMarginPeekState {
  readonly targetId: string;
  readonly topPx: number;
}

function makeSyntheticMissingHomeNode(): WikiNode {
  return {
    id: HOME_NODE_ID,
    title: "Home",
    type: "playbook",
    status: "active-truth",
    owners: [],
    scopes: [],
    invariants: {},
    links: {},
    body: "",
    rawMarkdown: "",
    wikilinks: [],
    provenance: {
      workspaceId: "wikiwiz",
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
      contentSha256: "",
      relativePath: HOME_RELATIVE_PATH,
    },
  };
}

/** Resolves the shell translator with the view-local `Home` dictionary taking precedence. */
function resolveTranslator(t: WikiWizTranslateFn | undefined, locale: string): PrimerTranslateFn {
  return createPrimerTranslator(t, locale);
}

function describeErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return String(err);
}

function isUnsupportedRpcMethodError(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = String((err as { code?: unknown }).code);
    return code === "UNKNOWN_METHOD" || code === "UNIMPLEMENTED";
  }
  return false;
}

/** Crisp `12px` stroke chevron for collapsed disclosures. */
function DisclosureChevron(): JSX.Element {
  return (
    <svg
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
      <path d="M4.5 2.5 L8 6 L4.5 9.5" />
    </svg>
  );
}

function FolderIcon(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 4.5 A1.5 1.5 0 0 1 3.5 3 H6.2 L7.6 4.5 H12.5 A1.5 1.5 0 0 1 14 6 V11.5 A1.5 1.5 0 0 1 12.5 13 H3.5 A1.5 1.5 0 0 1 2 11.5 Z" />
    </svg>
  );
}

function CopyIcon(): JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" />
      <path d="M10.5 5.5 V3.8 A1.3 1.3 0 0 0 9.2 2.5 H3.8 A1.3 1.3 0 0 0 2.5 3.8 V9.2 A1.3 1.3 0 0 0 3.8 10.5 H5.5" />
    </svg>
  );
}

function CheckIcon(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.2 8.4 L6.4 11.6 L12.8 4.8" />
    </svg>
  );
}

function ArrowLeftIcon(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.5 3.5 L6 8 L10.5 12.5" />
    </svg>
  );
}

function SparkIcon(): JSX.Element {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 1.5 L9.5 6.5 L14.5 8 L9.5 9.5 L8 14.5 L6.5 9.5 L1.5 8 L6.5 6.5 Z" />
    </svg>
  );
}

function folderSlugFromPath(folderPath: string | undefined | null): string {
  if (typeof folderPath !== "string") {
    return "";
  }
  const clean = folderPath.trim().replace(/[\\/]+$/u, "");
  if (clean.length === 0) {
    return "";
  }
  const parts = clean.split(/[\\/]+/u).filter((p) => p.length > 0);
  return parts.at(-1) ?? "";
}

/**
 * Calm zero-project welcome screen (`D022` §3) shown when no folder or workspace is active.
 * Replaces VS Code's dormant error banner with host-open folders (`Open in this window`) and
 * native OS `Add project` folder picker (manual path entry is shown only when no native picker exists).
 */
export function ZeroProjectWelcomeView({
  rpc,
  locale = "en",
  t,
  discoveredFolders: propDiscoveredFolders,
  supportsNativePicker: propSupportsNativePicker,
  onFolderSelected,
  onWorkspaceRegistered,
}: ZeroProjectWelcomeViewProps): JSX.Element {
  useEffect(() => mountHomeViewStyles(), []);

  const tr = useMemo<PrimerTranslateFn>(() => resolveTranslator(t, locale), [t, locale]);
  const [fetchedFolders, setFetchedFolders] = useState<readonly DiscoveredOpenFolder[]>([]);
  const [discoveredPicker, setDiscoveredPicker] = useState<boolean | undefined>(undefined);
  const [manualPath, setManualPath] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [picking, setPicking] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (propDiscoveredFolders !== undefined) {
      return undefined;
    }
    const discover = rpc.discoverOpenFolders;
    if (typeof discover !== "function") {
      return undefined;
    }
    let cancelled = false;
    void discover({ includeInitialized: true })
      .then((res) => {
        if (cancelled || !mountedRef.current) {
          return;
        }
        setFetchedFolders(Array.isArray(res?.folders) ? res.folders : []);
        if (typeof res?.supportsNativePicker === "boolean") {
          setDiscoveredPicker(res.supportsNativePicker);
        }
      })
      .catch(() => {
        // Degrade calmly when host does not expose discoverOpenFolders.
      });
    return () => {
      cancelled = true;
    };
  }, [propDiscoveredFolders, rpc]);

  const effectiveSupportsNativePicker = useMemo(() => {
    if (propSupportsNativePicker !== undefined) {
      return propSupportsNativePicker;
    }
    if (discoveredPicker !== undefined) {
      return discoveredPicker;
    }
    return typeof rpc.pickFolder === "function";
  }, [propSupportsNativePicker, discoveredPicker, rpc]);

  const folders = propDiscoveredFolders ?? fetchedFolders;

  const openFolderPath = useCallback(
    async (folderPath: string, displayName?: string | null) => {
      const cleanPath = folderPath.trim();
      if (cleanPath.length === 0) {
        setErrorText(tr("welcomePathRequired"));
        return;
      }
      setBusy(true);
      setErrorText(null);
      try {
        if (typeof onFolderSelected === "function") {
          await onFolderSelected(cleanPath, displayName);
          return;
        }
        if (typeof rpc.registerWorkspace === "function") {
          const explicitName = displayName?.trim() ?? "";
          const result = await rpc.registerWorkspace({
            workspacePath: cleanPath,
            ...(explicitName.length > 0 ? { name: explicitName } : {}),
          });
          if (!mountedRef.current) {
            return;
          }
          await onWorkspaceRegistered?.(result);
        }
      } catch (err) {
        if (mountedRef.current) {
          setErrorText(tr("welcomeError", { message: describeErrorMessage(err) }));
        }
      } finally {
        if (mountedRef.current) {
          setBusy(false);
        }
      }
    },
    [onFolderSelected, onWorkspaceRegistered, rpc, tr],
  );

  const handleChooseFolder = useCallback(async () => {
    if (typeof rpc.pickFolder !== "function") {
      setDiscoveredPicker(false);
      return;
    }
    setPicking(true);
    setErrorText(null);
    try {
      const picked = await rpc.pickFolder({ title: tr("welcomeTitle") });
      if (!mountedRef.current) {
        return;
      }
      if (!picked.supportsNativePicker) {
        setDiscoveredPicker(false);
        return;
      }
      if (!picked.cancelled && picked.folderPath) {
        // Omit auto-derived folder basename so existing initialized vaults keep their custom name.
        await openFolderPath(picked.folderPath);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorText(tr("welcomeError", { message: describeErrorMessage(err) }));
      }
    } finally {
      if (mountedRef.current) {
        setPicking(false);
      }
    }
  }, [openFolderPath, rpc, tr]);

  return (
    <article
      className="ww-home"
      data-wikiweb-view="home"
      data-home-view="true"
      data-zero-project-welcome="true"
      aria-label={tr("welcomeAriaLabel")}
    >
      <section className="ww-welcome" aria-labelledby="ww-welcome-title">
        <h1 className="ww-home-onboarding-title" id="ww-welcome-title" data-welcome-title="true">
          {tr("welcomeTitle")}
        </h1>
        <p className="ww-home-onboarding-lede">{tr("welcomeLede")}</p>

        {folders.length > 0 ? (
          <div className="ww-welcome-section" data-welcome-open-folders="true">
            <div className="ww-onb-field-head">
              <p className="ww-welcome-section-label">{tr("welcomeOpenInWindow")}</p>
              <span className="ww-onb-muted">
                {tr("welcomeFoldersCount", { count: folders.length })}
              </span>
            </div>
            <div className="ww-welcome-folder-list">
              {folders.map((folder) => {
                const slug = folderSlugFromPath(folder.folderPath);
                const isReady = folder.alreadyInitialized === true;
                const hasBackup = !isReady && Boolean(folder.matchedBackupVaultSlug);
                const subtitle = isReady
                  ? tr("welcomeStatusReady")
                  : hasBackup
                    ? tr("welcomeStatusBackup")
                    : slug.length > 0
                      ? `${tr("welcomeStatusExisting")} · ${slug}`
                      : tr("welcomeStatusExisting");
                const actionLabel = isReady
                  ? tr("welcomeOpenFolderAction")
                  : hasBackup
                    ? tr("welcomeReconnectAction")
                    : tr("welcomeSetupFolderAction");
                return (
                  <div
                    key={folder.folderPath}
                    className="ww-welcome-folder-row"
                    data-welcome-folder-row={folder.folderPath}
                  >
                    <span className="ww-welcome-folder-meta">
                      <span className="ww-welcome-folder-icon">
                        <FolderIcon />
                      </span>
                      <span className="ww-welcome-folder-text">
                        <span className="ww-welcome-folder-name-line">
                          <span className="ww-welcome-folder-name">{folder.displayName}</span>
                          {isReady ? (
                            <span className="ww-onb-pill" data-welcome-status="ready">
                              {tr("welcomeReadyBadge")}
                            </span>
                          ) : null}
                          {hasBackup ? (
                            <span
                              className="ww-onb-pill ww-onb-pill-success"
                              data-welcome-status="backup"
                            >
                              {tr("welcomeBackupFound")}
                            </span>
                          ) : null}
                        </span>
                        <span className="ww-welcome-folder-sub">{subtitle}</span>
                      </span>
                    </span>
                    <button
                      type="button"
                      className="ww-welcome-open-btn"
                      data-welcome-open-folder={folder.folderPath}
                      disabled={busy}
                      onClick={() => {
                        void openFolderPath(
                          folder.folderPath,
                          isReady ? undefined : folder.displayName,
                        );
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
          <div className="ww-home-onboarding-actions">
            <button
              type="button"
              className="ww-home-onboarding-primary"
              data-welcome-action="add-project"
              disabled={busy || picking}
              onClick={() => {
                void handleChooseFolder();
              }}
            >
              <FolderIcon />
              <span>{picking ? tr("welcomeChoosingFolder") : tr("welcomeChooseFolder")}</span>
            </button>
          </div>
        ) : (
          <div className="ww-welcome-manual-form" data-welcome-manual-form="true">
            <label className="ww-home-onboarding-field">
              <span className="ww-home-onboarding-field-label">{tr("welcomePathLabel")}</span>
              <input
                type="text"
                className="ww-home-onboarding-input"
                data-welcome-field="path"
                spellCheck={false}
                autoComplete="off"
                placeholder={tr("welcomePathPlaceholder")}
                value={manualPath}
                disabled={busy}
                onChange={(event) => {
                  setErrorText(null);
                  setManualPath(event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (isImeComposingEvent(event)) {
                    return;
                  }
                  if (event.key === "Enter") {
                    event.preventDefault?.();
                    void openFolderPath(manualPath);
                  }
                }}
              />
            </label>
            <div className="ww-home-onboarding-actions">
              <button
                type="button"
                className="ww-home-onboarding-primary"
                data-welcome-action="submit-manual-path"
                disabled={busy}
                onClick={() => {
                  void openFolderPath(manualPath);
                }}
              >
                {busy ? tr("welcomeOpeningPath") : tr("welcomeOpenPathAction")}
              </button>
            </div>
            <p className="ww-welcome-remote-note">{tr("welcomeRemoteFallbackNote")}</p>
          </div>
        )}

        {errorText !== null ? (
          <p className="ww-home-onboarding-error" role="alert" data-welcome-error="true">
            {errorText}
          </p>
        ) : null}
      </section>
    </article>
  );
}

/**
 * Storage-First Project Onboarding (`D018`, `D022` §4, `D023`, `WOS-142`).
 */
export function PrimerOnboardingView({
  rpc,
  scope,
  locale = "en",
  t,
  onOnboardingCompleted,
  onOpenAiSettings,
  onHandoffAction,
  globalAiSettings: propGlobalAiSettings,
  supportsCodingAgentHandoff,
  codingAgentHandoffMode: propHandoffMode,
  copyText,
  preferHostCopyFirst,
  onHandoffInitiated,
  onReconnectBackup,
}: PrimerOnboardingViewProps): JSX.Element {
  useEffect(() => mountHomeViewStyles(), []);

  const tr = useMemo<PrimerTranslateFn>(() => resolveTranslator(t, locale), [t, locale]);

  const [onboardingPreview, setOnboardingPreview] = useState<OnboardingPreviewState>({
    status: "idle",
  });
  const [onboardingRun, setOnboardingRun] = useState<OnboardingRunState>({
    status: "idle",
  });
  const [onboardingRetryNonce, setOnboardingRetryNonce] = useState<number>(0);

  // Calm two-step progressive setup for existing folders (`WOS-182`).
  const [setupStep, setSetupStep] = useState<1 | 2>(1);
  // D022 §4: editable project name derived strictly from folder basename (ignoring package.json)
  const [projectNameInput, setProjectNameInput] = useState<string>(() =>
    humanizeFolderBasename(scope.workspacePath),
  );
  // D018: explicit two-mode storage radio choice on both empty and existing folders
  const [storageMode, setStorageMode] = useState<StorageMode>("managed-separate");
  const [inRepoHistoryMode, setInRepoHistoryMode] = useState<InRepoHistoryMode>("with-project");
  // D022 §4: CustomDropdown starter-draft model selector defaulting to best available
  const [selectedStarterModelId, setSelectedStarterModelId] = useState<string | null>(null);
  // D022 §4: optional task tracker / more setup options disclosure collapsed by default
  const [plannerExpanded, setPlannerExpanded] = useState<boolean>(false);
  const [onboardingPlanningDraft, setOnboardingPlanningDraft] = useState<PlanningDraft>(() =>
    createPlanningDraft(null),
  );
  // D023 §1: optional closed-API coding-agent handoff state
  const [fetchedGlobalAi, setFetchedGlobalAi] = useState<AiGlobalSettings | null>(null);
  const [handoffState, setHandoffState] = useState<
    | { readonly status: "idle" }
    | { readonly status: "loading" }
    | { readonly status: "done"; readonly message: string }
    | { readonly status: "error"; readonly message: string }
  >({ status: "idle" });

  const mountedRef = useRef<boolean>(true);
  const onboardingRootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Scroll the stage back to top when switching between Step 1 and Step 2 so compact sidebars
  // never clip the step bar or Back button under the header (`WOS-183` visual review).
  useEffect(() => {
    let cursor: HTMLElement | null = onboardingRootRef.current ?? null;
    while (cursor !== null && cursor !== undefined) {
      if (typeof cursor.scrollTop === "number" && cursor.scrollTop > 0) {
        cursor.scrollTop = 0;
      }
      cursor = cursor.parentElement ?? null;
    }
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
  }, [setupStep]);

  // Zero-LLM source scan + live model disclosure before a single token is spent (`D011` / `D022`).
  useEffect(() => {
    let cancelled = false;
    setOnboardingPreview({ status: "loading" });
    void (async () => {
      try {
        if (!rpc.previewOnboarding) {
          throw new Error("onboarding.preview is unavailable");
        }
        const preview = await rpc.previewOnboarding({
          ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
        });
        if (cancelled || !mountedRef.current) {
          return;
        }
        setOnboardingPreview({ status: "ready", preview });
        setProjectNameInput(resolveOnboardingEditableProjectName(preview, scope.workspacePath));
        setStorageMode(preview.defaultStorageMode ?? "managed-separate");
        setSelectedStarterModelId(resolveOnboardingDefaultStarterModelId(preview));
      } catch {
        if (!cancelled && mountedRef.current) {
          setOnboardingPreview({ status: "error" });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rpc, scope.mode, scope.workspacePath, onboardingRetryNonce]);

  // Optionally fetch global AI capabilities to detect closed-API coding-agent editors (`D023`).
  useEffect(() => {
    if (propGlobalAiSettings !== undefined || typeof rpc.getGlobalAiSettings !== "function") {
      return undefined;
    }
    let cancelled = false;
    void rpc
      .getGlobalAiSettings(
        scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {},
      )
      .then((res) => {
        if (!cancelled && mountedRef.current) {
          setFetchedGlobalAi(res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [propGlobalAiSettings, rpc, scope.workspacePath]);

  const effectiveGlobalAi =
    propGlobalAiSettings !== undefined ? propGlobalAiSettings : fetchedGlobalAi;

  const onboardingPreviewData =
    onboardingPreview.status === "ready" ? onboardingPreview.preview : null;
  const isEmptyFolder = shouldAutoStartEmptyOnboarding(onboardingPreviewData);
  const titleProjectName =
    projectNameInput.trim() ||
    resolveOnboardingProjectName(onboardingPreviewData, scope.workspacePath);
  const onboardingChips = summarizeOnboardingSources(onboardingPreviewData);
  const onboardingCommitCount = countOnboardingCommits(onboardingPreviewData);
  const availableStarterModels = useMemo(
    () => resolveOnboardingAvailableStarterModels(onboardingPreviewData),
    [onboardingPreviewData],
  );
  const recommendedStarterModelId = useMemo(
    () => resolveOnboardingDefaultStarterModelId(onboardingPreviewData),
    [onboardingPreviewData],
  );
  const onboardingModel = resolveOnboardingModelDisclosure(onboardingPreviewData?.aiSettings);
  const isGitRepo = onboardingPreviewData?.isGitRepo === true;
  const matchedBackupSlug = onboardingPreviewData?.matchedBackupVaultSlug ?? null;

  const modelDropdownOptions = useMemo<readonly CustomDropdownOption<string>[]>(() => {
    const multipleProviders =
      new Set(availableStarterModels.map((opt) => opt.provider)).size > 1;
    return availableStarterModels.map((opt) => {
      const isRecommended =
        recommendedStarterModelId !== null && opt.model === recommendedStarterModelId;
      return {
        value: opt.model,
        label: opt.modelName || opt.model,
        ...(multipleProviders && opt.providerName ? { description: opt.providerName } : {}),
        ...(isRecommended ? { badge: tr("onboardingModelRecommendedBadge") } : {}),
      };
    });
  }, [availableStarterModels, recommendedStarterModelId, tr]);

  const plannerPresetOptions = useMemo<readonly CustomDropdownOption<OnboardingPlannerPreset>[]>(
    () =>
      ONBOARDING_PLANNER_PRESETS.map((preset) => ({
        value: preset.id,
        label: tr(preset.labelKey),
      })),
    [tr],
  );

  const effectiveHandoffMode: "direct-chat" | "clipboard-prompt" =
    propHandoffMode ?? "direct-chat";
  const effectiveHostLabel =
    effectiveGlobalAi?.capabilities?.hostLabel?.trim() || "coding assistant";
  const folderSlug = folderSlugFromPath(
    onboardingPreviewData?.workspacePath ?? scope.workspacePath,
  );

  const showCodingAgentHandoff = useMemo(() => {
    if (availableStarterModels.length > 0) {
      return false;
    }
    if (effectiveGlobalAi?.source === "off") {
      return false;
    }
    if (supportsCodingAgentHandoff !== undefined) {
      return supportsCodingAgentHandoff === true;
    }
    return effectiveGlobalAi?.capabilities?.planeA === "coding-agent-handoff";
  }, [availableStarterModels.length, effectiveGlobalAi, supportsCodingAgentHandoff]);

  const executeVaultInitialize = useCallback(
    async (
      mode: OnboardingRunMode,
      options?: { readonly includePlanning?: boolean },
    ): Promise<OnboardingRunResult> => {
      const cleanName = projectNameInput.trim();
      const planning =
        options?.includePlanning === true
          ? buildWorkspacePlanningConfig(onboardingPlanningDraft)
          : undefined;
      const payload: OnboardingInitializeParams = {
        mode,
        storageMode,
        ...(scope.workspacePath !== undefined
          ? { workspacePath: scope.workspacePath }
          : {}),
        ...(cleanName.length > 0 ? { projectName: cleanName } : {}),
        ...(storageMode === "in-repo" && isGitRepo ? { inRepoHistoryMode } : {}),
        ...(mode === "starter-pack" && selectedStarterModelId !== null
          ? { starterModelId: selectedStarterModelId }
          : {}),
        ...(planning !== undefined ? { planning } : {}),
      };

      if (typeof rpc.initializeOnboarding === "function") {
        try {
          return await rpc.initializeOnboarding(payload);
        } catch (initErr) {
          if (!isUnsupportedRpcMethodError(initErr) || typeof rpc.runOnboarding !== "function") {
            throw initErr;
          }
          return await rpc.runOnboarding(payload);
        }
      }
      if (typeof rpc.runOnboarding === "function") {
        return await rpc.runOnboarding(payload);
      }
      throw new Error("onboarding.initialize is unavailable");
    },
    [
      inRepoHistoryMode,
      isGitRepo,
      onboardingPlanningDraft,
      projectNameInput,
      rpc,
      scope.workspacePath,
      selectedStarterModelId,
      storageMode,
    ],
  );

  const handleOnboardingSubmit = useCallback(
    (mode: OnboardingRunMode, options?: { readonly includePlanning?: boolean }) => {
      if (onboardingRun.status === "loading") {
        return;
      }
      setOnboardingRun({ status: "loading", mode });
      void (async () => {
        try {
          const result = await executeVaultInitialize(mode, options);
          if (!mountedRef.current) {
            return;
          }
          setOnboardingRun({ status: "idle" });
          await onOnboardingCompleted?.(result);
        } catch {
          if (mountedRef.current) {
            setOnboardingRun({ status: "error", mode });
          }
        }
      })();
    },
    [executeVaultInitialize, onboardingRun.status, onOnboardingCompleted],
  );

  const handleHandoff = useCallback(() => {
    if (handoffState.status === "loading") {
      return;
    }
    const cleanName = titleProjectName || "this project";
    const workspaceLabel = scope.workspacePath ? ` (workspace: ${scope.workspacePath})` : "";
    const defaultPrompt = `/wikiwiz-onboard\nDraft a starter knowledge base for ${cleanName}${workspaceLabel} and stage the drafts in Inbox for review.`;
    const handoffParams: AiHandoffActionParams = {
      action: "onboard-starter-pack",
      ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
      skillName: "wikiwiz-onboard",
      prompt: defaultPrompt,
      target: "new",
    };
    setHandoffState({ status: "loading" });
    void (async () => {
      try {
        // Vault-first handoff (`WOS-182`, `D018`, `D023` §1):
        // Persist user's explicit storage mode & project name first (0 LLM calls).
        let initResult: OnboardingRunResult | null = null;
        if (
          typeof rpc.initializeOnboarding === "function" ||
          typeof rpc.runOnboarding === "function"
        ) {
          initResult = await executeVaultInitialize("empty-vault", {
            includePlanning: onboardingPlanningDraft.mode === "external-tracker",
          });
        }

        let res: AiHandoffActionResult | void;
        if (typeof onHandoffAction === "function") {
          res = await onHandoffAction(handoffParams);
        } else if (typeof rpc.handoffAiAction === "function") {
          res = await rpc.handoffAiAction(handoffParams);
        } else {
          throw new Error("ai.handoffAction is unavailable");
        }

        const copyablePrompt =
          res && typeof res.copyablePrompt === "string" && res.copyablePrompt.trim().length > 0
            ? res.copyablePrompt.trim()
            : defaultPrompt;
        const resolvedMode: "direct-chat" | "clipboard-prompt" =
          effectiveHandoffMode === "clipboard-prompt" ||
          !res ||
          res.dispatched === false ||
          res.mode === "clipboard-fallback" ||
          res.mode === "unsupported"
            ? "clipboard-prompt"
            : "direct-chat";

        // Never auto-copy to clipboard behind the user's back; let the explicit Copy button
        // on the listening card write to the clipboard only when clicked.
        const copiedToClipboard = false;

        const message =
          res && typeof res.message === "string" && res.message.trim().length > 0
            ? res.message.trim()
            : resolvedMode === "clipboard-prompt"
              ? tr("handoffTitleClipboard", { project: cleanName })
              : tr("onboardingHandoffDone");

        if (mountedRef.current) {
          setHandoffState({ status: "done", message });
        }
        onHandoffInitiated?.({
          projectName: cleanName,
          storageMode,
          mode: resolvedMode,
          hostLabel: effectiveHostLabel,
          copyablePrompt,
          copiedToClipboard,
        });
        if (initResult !== null) {
          await onOnboardingCompleted?.(initResult);
        }
      } catch {
        if (mountedRef.current) {
          setHandoffState({ status: "error", message: tr("onboardingHandoffError") });
        }
      }
    })();
  }, [
    effectiveHandoffMode,
    effectiveHostLabel,
    executeVaultInitialize,
    handoffState.status,
    onHandoffAction,
    onHandoffInitiated,
    onOnboardingCompleted,
    onboardingPlanningDraft.mode,
    preferHostCopyFirst,
    copyText,
    rpc,
    scope.workspacePath,
    storageMode,
    titleProjectName,
    tr,
  ]);

  const handleOnboardingRetry = useCallback(() => {
    setOnboardingRetryNonce((nonce) => nonce + 1);
  }, []);

  const onboardingRunMode = onboardingRun.status === "idle" ? null : onboardingRun.mode;

  const renderStorageSelector = (): JSX.Element => (
    <div className="ww-home-onboarding-storage" data-onboarding-storage="true">
      <p className="ww-home-onboarding-field-label">{tr("onboardingStorageLabel")}</p>
      <div
        className="ww-onb-radio-stack"
        role="radiogroup"
        aria-label={tr("onboardingStorageLabel")}
        data-onboarding-storage-group="true"
      >
        <button
          type="button"
          role="radio"
          className="ww-home-onboarding-radio-card ww-onb-radio-card-row"
          aria-checked={storageMode === "managed-separate" ? "true" : "false"}
          data-onboarding-storage-mode="managed-separate"
          data-active={storageMode === "managed-separate" ? "true" : "false"}
          onClick={() => setStorageMode("managed-separate")}
        >
          <span className="ww-onb-radio-ring" aria-hidden="true">
            <span className="ww-onb-radio-dot" />
          </span>
          <span className="ww-onb-radio-body">
            <span className="ww-home-onboarding-radio-title">
              {tr("onboardingStorageSeparateTitle")}
            </span>
            <span className="ww-home-onboarding-radio-desc">
              {tr("onboardingStorageSeparateDesc")}
            </span>
            <span className="ww-onb-radio-note">{tr("onboardingStorageSeparateNote")}</span>
          </span>
        </button>

        <button
          type="button"
          role="radio"
          className="ww-home-onboarding-radio-card ww-onb-radio-card-row"
          aria-checked={storageMode === "in-repo" ? "true" : "false"}
          data-onboarding-storage-mode="in-repo"
          data-active={storageMode === "in-repo" ? "true" : "false"}
          onClick={() => setStorageMode("in-repo")}
        >
          <span className="ww-onb-radio-ring" aria-hidden="true">
            <span className="ww-onb-radio-dot" />
          </span>
          <span className="ww-onb-radio-body">
            <span className="ww-home-onboarding-radio-title">
              {tr("onboardingStorageInRepoTitle")}
            </span>
            <span className="ww-home-onboarding-radio-desc">
              {tr("onboardingStorageInRepoDesc")}
            </span>
            <span className="ww-onb-radio-note">{tr("onboardingStorageInRepoNote")}</span>
          </span>
        </button>
      </div>

      {storageMode === "in-repo" && isGitRepo ? (
        <div className="ww-onb-nested-panel" data-onboarding-history-group="true">
          <p className="ww-home-onboarding-field-label">{tr("onboardingHistoryLabel")}</p>
          <div
            className="ww-home-onboarding-radio-group"
            role="radiogroup"
            aria-label={tr("onboardingHistoryLabel")}
          >
            <button
              type="button"
              role="radio"
              className="ww-home-onboarding-radio-card ww-onb-radio-card-row"
              aria-checked={inRepoHistoryMode === "with-project" ? "true" : "false"}
              data-onboarding-history-mode="with-project"
              data-active={inRepoHistoryMode === "with-project" ? "true" : "false"}
              onClick={() => setInRepoHistoryMode("with-project")}
            >
              <span className="ww-onb-radio-ring" aria-hidden="true">
                <span className="ww-onb-radio-dot" />
              </span>
              <span className="ww-onb-radio-body">
                <span className="ww-home-onboarding-radio-title">
                  {tr("onboardingHistoryWithProjectTitle")}
                </span>
                <span className="ww-home-onboarding-radio-desc">
                  {tr("onboardingHistoryWithProjectDesc")}
                </span>
              </span>
            </button>

            <button
              type="button"
              role="radio"
              className="ww-home-onboarding-radio-card ww-onb-radio-card-row"
              aria-checked={inRepoHistoryMode === "auto-background" ? "true" : "false"}
              data-onboarding-history-mode="auto-background"
              data-active={inRepoHistoryMode === "auto-background" ? "true" : "false"}
              onClick={() => setInRepoHistoryMode("auto-background")}
            >
              <span className="ww-onb-radio-ring" aria-hidden="true">
                <span className="ww-onb-radio-dot" />
              </span>
              <span className="ww-onb-radio-body">
                <span className="ww-home-onboarding-radio-title">
                  {tr("onboardingHistoryAutoTitle")}
                </span>
                <span className="ww-home-onboarding-radio-desc">
                  {tr("onboardingHistoryAutoDesc")}
                </span>
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );

  const renderPlannerFields = (): JSX.Element => (
    <div data-home-onboarding-planner-body="true">
      <p className="ww-home-onboarding-planner-body">{tr("onboardingPlannerBody")}</p>
      <div
        className="ww-home-onboarding-planner-choices"
        role="group"
        aria-label={tr("onboardingPlannerTitle")}
      >
        <button
          type="button"
          className="ww-home-onboarding-planner-choice"
          data-home-onboarding-planner-mode="external-tracker"
          data-selected={
            onboardingPlanningDraft.mode === "external-tracker" ? "true" : "false"
          }
          aria-pressed={onboardingPlanningDraft.mode === "external-tracker"}
          onClick={() =>
            setOnboardingPlanningDraft((prev) =>
              applyPlanningPreset(prev, prev.preset === "none" ? "linear" : prev.preset),
            )
          }
        >
          {tr("onboardingPlannerConnect")}
        </button>
        <button
          type="button"
          className="ww-home-onboarding-planner-choice"
          data-home-onboarding-planner-mode="knowledge-only"
          data-selected={
            onboardingPlanningDraft.mode === "knowledge-only" ? "true" : "false"
          }
          aria-pressed={onboardingPlanningDraft.mode === "knowledge-only"}
          onClick={() =>
            setOnboardingPlanningDraft((prev) => ({
              ...prev,
              mode: "knowledge-only",
              adapter: "none",
            }))
          }
        >
          {tr("onboardingPlannerKnowledgeOnly")}
        </button>
      </div>
      {onboardingPlanningDraft.mode === "external-tracker" ? (
        <div
          className="ww-home-onboarding-planner-presets"
          data-home-onboarding-planner-presets="true"
        >
          <CustomDropdown<OnboardingPlannerPreset>
            size="sm"
            value={
              ONBOARDING_PLANNER_PRESETS.some(
                (preset) => preset.id === onboardingPlanningDraft.preset,
              )
                ? (onboardingPlanningDraft.preset as OnboardingPlannerPreset)
                : "linear"
            }
            options={plannerPresetOptions}
            onChange={(preset) =>
              setOnboardingPlanningDraft((prev) => applyPlanningPreset(prev, preset))
            }
            aria-label={tr("onboardingPlannerPresetSelectLabel")}
            data-testid="onboarding-planner-preset-dropdown"
          />
        </div>
      ) : null}
    </div>
  );

  const renderBackupBanner = (): JSX.Element | null =>
    matchedBackupSlug !== null ? (
      <div className="ww-onb-callout ww-onb-callout-success" data-onboarding-backup-match="true">
        <div className="ww-onb-callout-row">
          <div>
            <p className="ww-onb-callout-title">{tr("onboardingBackupMatchedTitle")}</p>
            <p className="ww-onb-callout-desc">{tr("onboardingBackupMatchedBody")}</p>
          </div>
          {onReconnectBackup ? (
            <button
              type="button"
              className="ww-home-onboarding-handoff-btn"
              data-home-onboarding-action="reconnect-backup"
              onClick={() => {
                void onReconnectBackup(matchedBackupSlug);
              }}
            >
              {tr("onboardingBackupReconnectAction")}
            </button>
          ) : null}
        </div>
      </div>
    ) : null;

  const renderStepHeader = (): JSX.Element => (
    <div className="ww-onb-step-bar" data-onboarding-step-bar="true">
      <div className="ww-onb-step-pills" role="tablist" aria-label={tr("onboardingAriaLabel")}>
        <button
          type="button"
          className="ww-onb-step-pill"
          data-onboarding-step-pill="1"
          data-active={setupStep === 1 ? "true" : "false"}
          data-done={setupStep === 2 ? "true" : "false"}
          aria-pressed={setupStep === 1}
          onClick={() => setSetupStep(1)}
        >
          {tr("onboardingStep1Label")}
        </button>
        <span className="ww-onb-step-sep" aria-hidden="true">
          {"\u203a"}
        </span>
        <button
          type="button"
          className="ww-onb-step-pill"
          data-onboarding-step-pill="2"
          data-active={setupStep === 2 ? "true" : "false"}
          aria-pressed={setupStep === 2}
          onClick={() => setSetupStep(2)}
        >
          {tr("onboardingStep2Label")}
        </button>
      </div>
    </div>
  );

  const isClipboardHandoff = effectiveHandoffMode === "clipboard-prompt";
  const disclosureLabel = showCodingAgentHandoff
    ? tr("onboardingMoreOptionsToggle")
    : tr("onboardingPlannerToggle");

  return (
    <article
      className="ww-home"
      data-wikiweb-view="home"
      data-home-view="true"
      data-home-onboarding-active="true"
      aria-label={tr("onboardingAriaLabel")}
    >
      <section
        ref={onboardingRootRef}
        className="ww-home-onboarding"
        data-home-onboarding="true"
        data-onboarding-folder-kind={isEmptyFolder ? "empty" : "existing"}
        data-onboarding-step={isEmptyFolder ? "1" : String(setupStep)}
        aria-labelledby="ww-home-onboarding-title"
      >
        {onboardingPreview.status === "loading" ? (
          <>
            <h1
              className="ww-home-onboarding-title"
              id="ww-home-onboarding-title"
              data-home-onboarding-title="true"
            >
              {titleProjectName.length > 0
                ? tr("onboardingStep1Title", { project: titleProjectName })
                : tr("onboardingStep1TitleNoName")}
            </h1>
            <p className="ww-home-state" role="status" data-home-onboarding-state="loading">
              {tr("onboardingLoading")}
            </p>
          </>
        ) : null}

        {onboardingPreview.status === "error" ? (
          <div className="ww-home-onboarding-error" data-home-onboarding-state="error">
            <h1
              className="ww-home-onboarding-title"
              id="ww-home-onboarding-title"
              data-home-onboarding-title="true"
            >
              {titleProjectName.length > 0
                ? tr("onboardingStep1Title", { project: titleProjectName })
                : tr("onboardingStep1TitleNoName")}
            </h1>
            <p role="alert">{tr("onboardingPreviewError")}</p>
            <div className="ww-home-onboarding-error-actions">
              <button
                type="button"
                className="ww-home-onboarding-retry"
                data-home-onboarding-action="retry-preview"
                onClick={handleOnboardingRetry}
              >
                {tr("onboardingRetry")}
              </button>
            </div>
          </div>
        ) : null}

        {onboardingPreview.status === "ready" && isEmptyFolder ? (
          <>
            <h1
              className="ww-home-onboarding-title"
              id="ww-home-onboarding-title"
              data-home-onboarding-title="true"
            >
              {titleProjectName.length > 0
                ? tr("onboardingStep1Title", { project: titleProjectName })
                : tr("onboardingStep1TitleNoName")}
            </h1>
            <p className="ww-home-onboarding-lede">{tr("onboardingEmptyFolderLede")}</p>

            {renderBackupBanner()}

            <label className="ww-home-onboarding-field">
              <span className="ww-onb-field-head">
                <span className="ww-home-onboarding-field-label">
                  {tr("onboardingProjectNameLabel")}
                </span>
                {folderSlug.length > 0 ? (
                  <span className="ww-onb-muted">
                    {tr("onboardingFolderLabel", { slug: folderSlug })}
                  </span>
                ) : null}
              </span>
              <input
                type="text"
                className="ww-home-onboarding-input"
                data-home-onboarding-name-input="true"
                autoComplete="off"
                placeholder={tr("onboardingProjectNamePlaceholder")}
                value={projectNameInput}
                onChange={(event) => setProjectNameInput(event.currentTarget.value)}
              />
            </label>

            {renderStorageSelector()}

            <div className="ww-home-onboarding-actions">
              <button
                type="button"
                className="ww-home-onboarding-primary"
                data-home-onboarding-action="empty-vault"
                disabled={onboardingRun.status === "loading"}
                onClick={() => handleOnboardingSubmit("empty-vault", { includePlanning: false })}
              >
                {onboardingRunMode === "empty-vault" && onboardingRun.status === "loading"
                  ? tr("onboardingEmptyLoading")
                  : tr("onboardingCreateKnowledgeBase")}
              </button>
            </div>
          </>
        ) : null}

        {onboardingPreview.status === "ready" && !isEmptyFolder && setupStep === 1 ? (
          <>
            {renderStepHeader()}

            <h1
              className="ww-home-onboarding-title"
              id="ww-home-onboarding-title"
              data-home-onboarding-title="true"
            >
              {titleProjectName.length > 0
                ? tr("onboardingStep1Title", { project: titleProjectName })
                : tr("onboardingStep1TitleNoName")}
            </h1>
            <p className="ww-home-onboarding-lede">{tr("onboardingStep1Lede")}</p>

            {renderBackupBanner()}

            <label className="ww-home-onboarding-field">
              <span className="ww-onb-field-head">
                <span className="ww-home-onboarding-field-label">
                  {tr("onboardingProjectNameLabel")}
                </span>
                {folderSlug.length > 0 ? (
                  <span className="ww-onb-muted">
                    {tr("onboardingFolderLabel", { slug: folderSlug })}
                  </span>
                ) : null}
              </span>
              <input
                type="text"
                className="ww-home-onboarding-input"
                data-home-onboarding-name-input="true"
                autoComplete="off"
                placeholder={tr("onboardingProjectNamePlaceholder")}
                value={projectNameInput}
                onChange={(event) => setProjectNameInput(event.currentTarget.value)}
              />
            </label>

            {renderStorageSelector()}

            <div className="ww-home-onboarding-actions">
              <button
                type="button"
                className="ww-home-onboarding-primary"
                data-home-onboarding-action="continue-step-2"
                onClick={() => setSetupStep(2)}
              >
                <span>{tr("onboardingContinueAction")}</span>
                <span aria-hidden="true">{"\u2192"}</span>
              </button>
            </div>
          </>
        ) : null}

        {onboardingPreview.status === "ready" && !isEmptyFolder && setupStep === 2 ? (
          <>
            {renderStepHeader()}

            <div className="ww-onb-back-row">
              <button
                type="button"
                className="ww-onb-back-btn"
                data-home-onboarding-action="back-to-storage"
                onClick={() => setSetupStep(1)}
              >
                <ArrowLeftIcon />
                <span>{tr("onboardingBackToStorage")}</span>
              </button>
            </div>

            <h1
              className="ww-home-onboarding-title"
              id="ww-home-onboarding-title"
              data-home-onboarding-title="true"
            >
              {tr("onboardingStep2Title")}
            </h1>

            <div className="ww-home-onboarding-sources" data-home-onboarding-sources="true">
              {onboardingChips.length > 0 || onboardingCommitCount > 0 ? (
                <>
                  <span className="ww-home-onboarding-sources-label">
                    {tr("onboardingSourcesInlineLabel")}
                  </span>
                  <ul className="ww-home-onboarding-chips">
                    {onboardingChips.map((chip) => (
                      <li
                        key={chip.kind}
                        className="ww-home-onboarding-chip"
                        data-home-onboarding-source={chip.kind}
                        data-home-onboarding-source-count={String(chip.count)}
                      >
                        <span>{tr(ONBOARDING_SOURCE_LABEL_KEYS[chip.kind])}</span>
                        <span className="ww-home-onboarding-chip-count">{chip.count}</span>
                      </li>
                    ))}
                    {onboardingCommitCount > 0 ? (
                      <li
                        className="ww-home-onboarding-chip"
                        data-home-onboarding-source="commits"
                        data-home-onboarding-source-count={String(onboardingCommitCount)}
                      >
                        <span>{tr("onboardingSourceHistory")}</span>
                        <span className="ww-home-onboarding-chip-count">
                          {onboardingCommitCount}
                        </span>
                      </li>
                    ) : null}
                  </ul>
                </>
              ) : (
                <p className="ww-home-onboarding-sources-empty">
                  {tr("onboardingSourcesEmpty")}
                </p>
              )}
            </div>

            {availableStarterModels.length > 0 ? (
              <div className="ww-onb-callout" data-home-onboarding-model="model">
                <div className="ww-home-onboarding-field">
                  <span className="ww-onb-field-head">
                    <span className="ww-home-onboarding-field-label">
                      {tr("onboardingModelStarterLabel")}
                    </span>
                    <span className="ww-onb-muted">{tr("onboardingModelDefaultHint")}</span>
                  </span>
                  <CustomDropdown<string>
                    value={selectedStarterModelId}
                    options={modelDropdownOptions}
                    onChange={(nextModel) => setSelectedStarterModelId(nextModel)}
                    aria-label={tr("onboardingModelStarterLabel")}
                    data-testid="onboarding-model-dropdown"
                  />
                </div>
                <div className="ww-home-onboarding-actions">
                  <button
                    type="button"
                    className="ww-home-onboarding-primary"
                    data-home-onboarding-action="starter-pack"
                    disabled={onboardingRun.status === "loading"}
                    onClick={() =>
                      handleOnboardingSubmit("starter-pack", { includePlanning: true })
                    }
                  >
                    <SparkIcon />
                    <span>
                      {onboardingRunMode === "starter-pack" && onboardingRun.status === "loading"
                        ? tr("onboardingStarterLoading")
                        : tr("onboardingDirectDraftAction")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ww-home-onboarding-secondary"
                    data-home-onboarding-action="empty-vault"
                    disabled={onboardingRun.status === "loading"}
                    onClick={() =>
                      handleOnboardingSubmit("empty-vault", { includePlanning: true })
                    }
                  >
                    {onboardingRunMode === "empty-vault" && onboardingRun.status === "loading"
                      ? tr("onboardingEmptyLoading")
                      : tr("onboardingEmptyAction")}
                  </button>
                </div>
              </div>
            ) : showCodingAgentHandoff ? (
              <div
                className="ww-onb-callout ww-onb-callout-info"
                data-home-onboarding-handoff="true"
                data-onboarding-handoff-mode={effectiveHandoffMode}
              >
                <p className="ww-onb-callout-title">
                  {isClipboardHandoff
                    ? tr("onboardingHandoffCardTitleClipboard")
                    : tr("onboardingHandoffCardTitleDirect", { host: effectiveHostLabel })}
                </p>
                <p className="ww-onb-callout-desc">
                  {isClipboardHandoff
                    ? tr("onboardingHandoffCardBodyClipboard")
                    : tr("onboardingHandoffCardBodyDirect")}
                </p>
                <div className="ww-home-onboarding-actions">
                  <button
                    type="button"
                    className="ww-home-onboarding-primary"
                    data-home-onboarding-action="handoff-coding-agent"
                    disabled={handoffState.status === "loading" || onboardingRun.status === "loading"}
                    onClick={handleHandoff}
                  >
                    {isClipboardHandoff ? <CopyIcon /> : <SparkIcon />}
                    <span>
                      {handoffState.status === "loading"
                        ? isClipboardHandoff
                          ? tr("onboardingHandoffLoadingClipboard")
                          : tr("onboardingHandoffLoadingDirect")
                        : isClipboardHandoff
                          ? tr("onboardingHandoffActionClipboard")
                          : tr("onboardingHandoffActionDirectChat")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ww-home-onboarding-secondary"
                    data-home-onboarding-action="empty-vault"
                    disabled={onboardingRun.status === "loading" || handoffState.status === "loading"}
                    onClick={() =>
                      handleOnboardingSubmit("empty-vault", { includePlanning: true })
                    }
                  >
                    {onboardingRunMode === "empty-vault" && onboardingRun.status === "loading"
                      ? tr("onboardingEmptyLoading")
                      : tr("onboardingEmptyAction")}
                  </button>
                </div>
                {handoffState.status === "done" || handoffState.status === "error" ? (
                  <p
                    className="ww-home-onboarding-handoff-status"
                    role={handoffState.status === "error" ? "alert" : "status"}
                    data-home-onboarding-handoff-status={handoffState.status}
                  >
                    {handoffState.message}
                  </p>
                ) : null}
              </div>
            ) : (
              <div
                className="ww-onb-callout"
                data-home-onboarding-model={onboardingModel.offline ? "offline" : "model"}
              >
                <div className="ww-home-onboarding-model-row">
                  <span className="ww-home-onboarding-model-value">
                    {onboardingModel.offline
                      ? tr("onboardingModelOffline")
                      : tr("onboardingModelLine", { model: onboardingModel.modelLabel })}
                  </span>
                  {onOpenAiSettings ? (
                    <button
                      type="button"
                      className="ww-home-onboarding-link-btn"
                      data-home-onboarding-action="configure-ai"
                      onClick={onOpenAiSettings}
                    >
                      {tr("onboardingConfigureAiLink")}
                    </button>
                  ) : null}
                </div>
                <div className="ww-home-onboarding-actions">
                  <button
                    type="button"
                    className="ww-home-onboarding-primary"
                    data-home-onboarding-action="starter-pack"
                    disabled={onboardingRun.status === "loading"}
                    onClick={() =>
                      handleOnboardingSubmit("starter-pack", { includePlanning: true })
                    }
                  >
                    {onboardingRunMode === "starter-pack" && onboardingRun.status === "loading"
                      ? tr("onboardingStarterLoading")
                      : tr("onboardingStarterAction")}
                  </button>
                  <button
                    type="button"
                    className="ww-home-onboarding-secondary"
                    data-home-onboarding-action="empty-vault"
                    disabled={onboardingRun.status === "loading"}
                    onClick={() =>
                      handleOnboardingSubmit("empty-vault", { includePlanning: true })
                    }
                  >
                    {onboardingRunMode === "empty-vault" && onboardingRun.status === "loading"
                      ? tr("onboardingEmptyLoading")
                      : tr("onboardingEmptyAction")}
                  </button>
                </div>
              </div>
            )}

            <div className="ww-home-onboarding-planner" data-home-onboarding-planner="true">
              <button
                type="button"
                className="ww-home-onboarding-planner-toggle"
                data-home-onboarding-planner-toggle="true"
                aria-expanded={plannerExpanded ? "true" : "false"}
                onClick={() => setPlannerExpanded((prev) => !prev)}
              >
                <span className="ww-home-onboarding-planner-caret" aria-hidden="true">
                  <DisclosureChevron />
                </span>
                <span>{disclosureLabel}</span>
              </button>

              {plannerExpanded ? (
                <div className="ww-onb-disclosure-panel">
                  {renderPlannerFields()}

                  {showCodingAgentHandoff ? (
                    <>
                      <div className="ww-onb-disclosure-row">
                        <div className="ww-onb-disclosure-inline">
                          <div>
                            <p className="ww-home-onboarding-planner-title">
                              {tr("onboardingOfflineTemplateTitle")}
                            </p>
                            <p className="ww-onb-muted">
                              {tr("onboardingOfflineTemplateDesc")}
                            </p>
                          </div>
                          <button
                            type="button"
                            className="ww-home-onboarding-handoff-btn"
                            data-home-onboarding-action="starter-pack"
                            disabled={onboardingRun.status === "loading"}
                            onClick={() =>
                              handleOnboardingSubmit("starter-pack", { includePlanning: true })
                            }
                          >
                            {tr("onboardingOfflineTemplateAction")}
                          </button>
                        </div>
                      </div>

                      {onOpenAiSettings ? (
                        <div className="ww-onb-disclosure-row">
                          <div className="ww-onb-disclosure-inline">
                            <div>
                              <p className="ww-home-onboarding-planner-title">
                                {tr("onboardingDirectAiTitle")}
                              </p>
                              <p className="ww-onb-muted">{tr("onboardingDirectAiDesc")}</p>
                            </div>
                            <button
                              type="button"
                              className="ww-home-onboarding-link-btn"
                              data-home-onboarding-action="configure-ai"
                              onClick={onOpenAiSettings}
                            >
                              {tr("onboardingConfigureAiLink")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        ) : null}

        {onboardingRun.status === "error" ? (
          <p className="ww-home-onboarding-error" role="alert" data-home-onboarding-error="true">
            {tr("onboardingRunError")}
          </p>
        ) : null}
      </section>
    </article>
  );
}

export function HomeView({
  rpc,
  scope,
  locale,
  t,
  catalogItems,
  catalogIndex,
  externalRefreshNonce,
  unreadCatchUpCount,
  catchUpData,
  onEditHomeNode,
  renderInlineProposals,
  onBootstrapDraftReady,
  workspaceInitialized,
  onOnboardingCompleted,
  onOpenCatchUp,
  onSelectDocument,
  onOpenPlannerSettings,
  onOpenHelp,
  noWorkspaceActive = false,
  discoveredFolders,
  supportsNativePicker,
  onWorkspaceRegistered,
  onOpenAiSettings,
  globalAiSettings,
  onHandoffAction,
  supportsCodingAgentHandoff,
  codingAgentHandoffMode,
  copyText,
  preferHostCopyFirst,
  onReconnectBackup,
  onJumpToWorkspace,
}: HomeViewExtendedProps): JSX.Element {
  useEffect(() => mountHomeViewStyles(), []);

  const tr = useMemo<PrimerTranslateFn>(
    () => resolveTranslator(t, locale ?? "en"),
    [t, locale],
  );

  const [homeState, setHomeState] = useState<HomeNodeState>({ status: "loading" });
  const [bootstrapState, setBootstrapState] = useState<HomeBootstrapState>({
    status: "idle",
  });
  const [activeHandoff, setActiveHandoff] = useState<ActiveHandoffSession | null>(null);
  const [handoffPromptExpanded, setHandoffPromptExpanded] = useState<boolean>(true);
  const [handoffCopiedFlash, setHandoffCopiedFlash] = useState<boolean>(false);
  const [peekState, setPeekState] = useState<HomeMarginPeekState | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const handoffPromptRef = useRef<HTMLPreElement | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(true);

  const clearPeekCloseTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPeekCloseTimer();
    };
  }, [clearPeekCloseTimer]);

  // Re-fetch canonical `wiki/home.md` on scope switches and after WYSIWYG saves / certifications.
  useEffect(() => {
    if (noWorkspaceActive || workspaceInitialized === false) {
      return;
    }
    let cancelled = false;
    setHomeState({ status: "loading" });
    void (async () => {
      try {
        const result = await rpc.getNode({
          nodeId: HOME_NODE_ID,
          resolution: "L2",
          scopeMode: scope.mode,
          ...(scope.workspacePath !== undefined
            ? { workspacePath: scope.workspacePath }
            : {}),
        });
        if (cancelled) {
          return;
        }
        if (!result.node) {
          setHomeState({ status: "missing" });
          return;
        }
        setHomeState({ status: "ready", node: result.node });
      } catch {
        if (!cancelled) {
          setHomeState({ status: "error" });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rpc, scope.mode, scope.workspacePath, externalRefreshNonce, workspaceInitialized, noWorkspaceActive]);

  // Prefer the shell's shared lookup; hydrate from `catalogItems` when only the raw catalog arrives.
  const effectiveCatalogIndex = useMemo<NodeTitleIndex | undefined>(() => {
    if (catalogIndex) {
      return catalogIndex;
    }
    if (!catalogItems || catalogItems.length === 0) {
      return undefined;
    }
    return new Map(catalogItems.map((item) => [item.id, item]));
  }, [catalogIndex, catalogItems]);

  const unreadCount = resolvePrimerUnreadCount(unreadCatchUpCount, catchUpData);

  const handleEdit = useCallback(() => {
    if (homeState.status !== "ready") {
      return;
    }
    onEditHomeNode?.(homeState.node);
  }, [homeState, onEditHomeNode]);

  const handleBootstrap = useCallback(() => {
    if (bootstrapState.status === "loading") {
      return;
    }
    setBootstrapState({ status: "loading" });
    void (async () => {
      try {
        const result: HomeBootstrapResult = await rpc.call("home.bootstrap", {
          scopeMode: scope.mode,
          ...(scope.workspacePath !== undefined
            ? { workspacePath: scope.workspacePath }
            : {}),
        });
        if (!mountedRef.current) {
          return;
        }
        setBootstrapState({ status: "idle" });
        onBootstrapDraftReady?.(result);
      } catch {
        if (mountedRef.current) {
          setBootstrapState({ status: "error" });
        }
      }
    })();
  }, [rpc, scope.mode, scope.workspacePath, onBootstrapDraftReady, bootstrapState.status]);

  const homeNode = homeState.status === "ready" ? homeState.node : null;
  const syntheticMissingNode = useMemo(makeSyntheticMissingHomeNode, []);

  const resolveWikilinkTopPx = useCallback((targetId: string): number => {
    const hostEl = articleRef.current;
    if (hostEl) {
      const candidates =
        typeof hostEl.querySelectorAll === "function"
          ? Array.from(hostEl.querySelectorAll("[data-atlas-wikilink]"))
          : [];
      let chip: Element | null =
        candidates.find((el) => el.getAttribute("data-atlas-wikilink") === targetId) ?? null;
      if (!chip && typeof hostEl.querySelector === "function") {
        try {
          chip = hostEl.querySelector(`[data-atlas-wikilink=${JSON.stringify(targetId)}]`);
        } catch {
          chip = null;
        }
      }
      if (
        chip &&
        typeof chip.getBoundingClientRect === "function" &&
        typeof hostEl.getBoundingClientRect === "function"
      ) {
        const hostTop = hostEl.getBoundingClientRect().top;
        const chipTop = chip.getBoundingClientRect().top;
        return Math.max(20, Math.round(chipTop - hostTop - 4));
      }
    }
    return 72;
  }, []);

  const handleHoverWikilink = useCallback(
    (targetId: string | null) => {
      clearPeekCloseTimer();
      if (targetId !== null) {
        setPeekState({ targetId, topPx: resolveWikilinkTopPx(targetId) });
        return;
      }
      hoverCloseTimerRef.current = setTimeout(() => {
        setPeekState(null);
      }, HOME_PEEK_CLOSE_MS);
    },
    [clearPeekCloseTimer, resolveWikilinkTopPx],
  );

  useEffect(() => {
    if (!peekState) {
      return;
    }
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isImeComposingEvent(event)) {
        return;
      }
      if (event.key === "Escape") {
        clearPeekCloseTimer();
        setPeekState(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [peekState, clearPeekCloseTimer]);

  const peekItem = peekState ? effectiveCatalogIndex?.get(peekState.targetId) : undefined;
  const peekDisplayTitle = peekState
    ? resolveNodeTitle(peekState.targetId, effectiveCatalogIndex)
    : "";
  const peekThesis = peekItem
    ? peekItem.l1Summary?.trim() ||
      extractHumanThesis(peekItem.l0Signature, peekItem.title) ||
      tr("homePeekSummaryUnavailable")
    : tr("homePeekSummaryUnavailable");

  const topProposalSlot =
    homeNode !== null && renderInlineProposals
      ? renderInlineProposals(homeNode, null)
      : null;
  const missingProposalSlot =
    homeState.status === "missing" && renderInlineProposals
      ? renderInlineProposals(syntheticMissingNode, null)
      : null;
  const sectionProposals =
    homeNode !== null && renderInlineProposals
      ? (anchorId: string): JSX.Element | null => {
          const slot = renderInlineProposals(homeNode, anchorId);
          if (!slot) {
            return null;
          }
          return (
            <div
              className="ww-home-inline-proposals"
              data-home-inline-proposals="section"
              data-home-section-proposals={anchorId}
            >
              {slot}
            </div>
          );
        }
      : undefined;

  const hasAnyKnowledgeDocs =
    (catalogItems !== undefined && catalogItems.length > 0) ||
    (effectiveCatalogIndex !== undefined && effectiveCatalogIndex.size > 0);

  const handleHandoffInitiated = useCallback((session: ActiveHandoffSession) => {
    setActiveHandoff(session);
    setHandoffPromptExpanded(session.mode === "clipboard-prompt");
    setHandoffCopiedFlash(session.copiedToClipboard);
  }, []);

  const handleCopyActiveHandoffPrompt = useCallback(() => {
    if (!activeHandoff) {
      return;
    }
    void copyTextToClipboard(activeHandoff.copyablePrompt, {
      hostCopyText: copyText,
      preferHostFirst: preferHostCopyFirst,
      fallbackSelectElement: handoffPromptRef.current,
    }).then((copied) => {
      if (copied && mountedRef.current) {
        setHandoffCopiedFlash(true);
      }
    });
  }, [activeHandoff, copyText, preferHostCopyFirst]);

  if (noWorkspaceActive) {
    return (
      <ZeroProjectWelcomeView
        rpc={rpc}
        locale={locale}
        {...(t !== undefined ? { t } : {})}
        {...(discoveredFolders !== undefined ? { discoveredFolders } : {})}
        {...(supportsNativePicker !== undefined ? { supportsNativePicker } : {})}
        {...(onWorkspaceRegistered !== undefined ? { onWorkspaceRegistered } : {})}
      />
    );
  }

  if (workspaceInitialized === false) {
    return (
      <PrimerOnboardingView
        rpc={rpc}
        scope={scope}
        locale={locale}
        {...(t !== undefined ? { t } : {})}
        {...(onOnboardingCompleted !== undefined ? { onOnboardingCompleted } : {})}
        {...(onOpenAiSettings !== undefined ? { onOpenAiSettings } : {})}
        {...(onHandoffAction !== undefined ? { onHandoffAction } : {})}
        {...(globalAiSettings !== undefined ? { globalAiSettings } : {})}
        {...(supportsCodingAgentHandoff !== undefined ? { supportsCodingAgentHandoff } : {})}
        {...(codingAgentHandoffMode !== undefined ? { codingAgentHandoffMode } : {})}
        {...(copyText !== undefined ? { copyText } : {})}
        {...(preferHostCopyFirst !== undefined ? { preferHostCopyFirst } : {})}
        onHandoffInitiated={handleHandoffInitiated}
        {...(onReconnectBackup !== undefined ? { onReconnectBackup } : {})}
      />
    );
  }

  if (activeHandoff !== null && homeNode === null) {
    const isClipboard = activeHandoff.mode === "clipboard-prompt";
    return (
      <article
        className="ww-home"
        data-wikiweb-view="home"
        data-home-view="true"
        data-home-handoff-loop={unreadCount > 0 ? "arrived" : "listening"}
        aria-label={tr("homeViewTitle")}
      >
        <section className="ww-home-onboarding">
          {unreadCount > 0 ? (
            <div className="ww-onb-callout ww-onb-callout-success" data-handoff-state="arrived">
              <h1 className="ww-home-onboarding-title">
                {tr("handoffArrivedTitle", { count: unreadCount })}
              </h1>
              <p className="ww-home-onboarding-lede">
                {tr("handoffArrivedBody", { project: activeHandoff.projectName })}
              </p>
              <div className="ww-home-onboarding-actions">
                <button
                  type="button"
                  className="ww-home-onboarding-primary"
                  data-home-action="review-handoff-drafts"
                  onClick={() => onOpenCatchUp()}
                >
                  <span>{tr("handoffArrivedAction")}</span>
                  <span aria-hidden="true">{"\u2192"}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="ww-onb-callout ww-onb-callout-info" data-handoff-state="listening">
              <span className="ww-onb-pulse-label">
                <span className="ww-onb-pulse-dot" aria-hidden="true" />
                <span>{tr("handoffListeningLabel")}</span>
              </span>
              <h1 className="ww-home-onboarding-title">
                {isClipboard
                  ? tr("handoffTitleClipboard", { project: activeHandoff.projectName })
                  : tr("handoffTitleDirect", { host: activeHandoff.hostLabel })}
              </h1>
              <p className="ww-home-onboarding-lede">
                {isClipboard
                  ? tr("handoffBodyClipboard", { project: activeHandoff.projectName })
                  : tr("handoffBodyDirect", { project: activeHandoff.projectName })}
              </p>

              {isClipboard ? (
                <div className="ww-onb-prompt-card">
                  <div className="ww-onb-prompt-header">
                    <span className="ww-onb-prompt-label">{tr("handoffPromptLabel")}</span>
                    <button
                      type="button"
                      className="ww-onb-prompt-copy-btn"
                      data-home-action="copy-handoff-prompt"
                      onClick={handleCopyActiveHandoffPrompt}
                    >
                      {handoffCopiedFlash ? <CheckIcon /> : <CopyIcon />}
                      <span>
                        {handoffCopiedFlash ? tr("handoffCopied") : tr("handoffCopyShort")}
                      </span>
                    </button>
                  </div>
                  <pre
                    ref={(el) => {
                      handoffPromptRef.current = el;
                    }}
                    className="ww-onb-prompt-box ww-onb-prompt-box-embedded"
                    data-home-handoff-prompt="true"
                  >
                    {activeHandoff.copyablePrompt}
                  </pre>
                </div>
              ) : (
                <div className="ww-onb-disclosure-panel">
                  <div className="ww-onb-callout-row">
                    <button
                      type="button"
                      className="ww-home-onboarding-planner-toggle"
                      data-home-action="toggle-handoff-prompt"
                      aria-expanded={handoffPromptExpanded ? "true" : "false"}
                      onClick={() => setHandoffPromptExpanded((prev) => !prev)}
                    >
                      <span className="ww-home-onboarding-planner-caret" aria-hidden="true">
                        <DisclosureChevron />
                      </span>
                      <span>
                        {handoffPromptExpanded
                          ? tr("handoffHidePrompt")
                          : tr("handoffShowPrompt")}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="ww-home-onboarding-handoff-btn"
                      data-home-action="copy-handoff-prompt"
                      onClick={handleCopyActiveHandoffPrompt}
                    >
                      {handoffCopiedFlash ? <CheckIcon /> : <CopyIcon />}
                      <span>
                        {handoffCopiedFlash ? tr("handoffCopied") : tr("handoffCopyPrompt")}
                      </span>
                    </button>
                  </div>
                  {handoffPromptExpanded ? (
                    <pre
                      ref={(el) => {
                        handoffPromptRef.current = el;
                      }}
                      className="ww-onb-prompt-box"
                      data-home-handoff-prompt="true"
                    >
                      {activeHandoff.copyablePrompt}
                    </pre>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </section>
      </article>
    );
  }

  return (
    <article
      ref={(el) => {
        articleRef.current = el;
      }}
      className="ww-home"
      data-wikiweb-view="home"
      data-home-view="true"
      aria-label={tr("homeViewTitle")}
    >
      <header className="ww-home-header">
        <h1 className="ww-home-title" data-home-heading="title">
          {tr("homeViewTitle")}
        </h1>
        {homeNode !== null ? (
          <div className="ww-home-actions">
            <button
              type="button"
              className="ww-home-action"
              data-home-action="edit"
              onClick={handleEdit}
            >
              {tr("homeEdit")}
            </button>
          </div>
        ) : null}
      </header>

      {homeState.status === "loading" ? (
        <p className="ww-home-state" role="status" data-home-state="loading">
          {tr("homeLoading")}
        </p>
      ) : null}

      {homeState.status === "error" ? (
        <p className="ww-home-state" role="alert" data-home-state="error">
          {tr("homeLoadError")}
        </p>
      ) : null}

      {homeState.status === "missing" ? (
        <>
          {missingProposalSlot ? (
            <div
              className="ww-home-inline-proposals"
              data-home-inline-proposals="top"
            >
              {missingProposalSlot}
            </div>
          ) : null}
          <section className="ww-home-empty" data-home-state="empty">
            <h2 className="ww-home-empty-title">
              {hasAnyKnowledgeDocs ? tr("homeEmptyTitle") : tr("homeReadyTitle")}
            </h2>
            <p className="ww-home-empty-body">
              {hasAnyKnowledgeDocs ? tr("homeEmptyBody") : tr("homeReadyBody")}
            </p>
            {hasAnyKnowledgeDocs ? (
              <div className="ww-home-empty-actions">
                <button
                  type="button"
                  className="ww-home-bootstrap"
                  data-home-action="bootstrap"
                  disabled={bootstrapState.status === "loading"}
                  onClick={handleBootstrap}
                >
                  {bootstrapState.status === "loading"
                    ? tr("homeBootstrapLoading")
                    : tr("homeBootstrapAction")}
                </button>
              </div>
            ) : null}
            {bootstrapState.status === "error" ? (
              <p
                className="ww-home-bootstrap-error"
                role="alert"
                data-home-bootstrap-error="true"
              >
                {tr("homeBootstrapError")}
              </p>
            ) : null}
            {onOpenPlannerSettings || onOpenHelp ? (
              <div className="ww-home-empty-links" data-home-empty-links="true">
                {onOpenPlannerSettings ? (
                  <button
                    type="button"
                    className="ww-home-empty-link"
                    data-home-action="open-planner"
                    onClick={onOpenPlannerSettings}
                  >
                    {tr("homeEmptyConnectPlanner")}
                  </button>
                ) : null}
                {onOpenHelp ? (
                  <button
                    type="button"
                    className="ww-home-empty-link"
                    data-home-action="open-help"
                    onClick={onOpenHelp}
                  >
                    {tr("homeEmptyHowItWorks")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>
        </>
      ) : null}

      {homeNode !== null ? (
        <>
          {topProposalSlot ? (
            <div
              className="ww-home-inline-proposals"
              data-home-inline-proposals="top"
            >
              {topProposalSlot}
            </div>
          ) : null}

          <div className="ww-home-prose" data-home-prose="true">
            <RichMarkdownArticle
              markdown={homeNode.body}
              {...(effectiveCatalogIndex !== undefined
                ? { catalogIndex: effectiveCatalogIndex }
                : {})}
              onSelectNode={onSelectDocument}
              onHoverWikilink={handleHoverWikilink}
              stripLeadingH1={true}
              {...(sectionProposals
                ? {
                    renderAfterHeading: (anchorId: string, level: 1 | 2 | 3 | 4 | 5 | 6) =>
                      level <= 2 ? sectionProposals(anchorId) : null,
                  }
                : {})}
            />
          </div>

          {peekState ? (
            <aside
              className="ww-home-peek-card"
              role="dialog"
              aria-label={peekDisplayTitle}
              data-home-margin-peek={peekState.targetId}
              data-atlas-margin-peek={peekState.targetId}
              style={{ top: `${peekState.topPx}px` }}
              onMouseEnter={clearPeekCloseTimer}
              onMouseLeave={() => {
                clearPeekCloseTimer();
                hoverCloseTimerRef.current = setTimeout(() => {
                  setPeekState(null);
                }, HOME_PEEK_CLOSE_MS);
              }}
            >
              <div className="ww-home-peek-top">
                <div className="ww-home-peek-badges">
                  {peekItem ? (
                    <>
                      <CertificationBadge
                        status={peekItem.status}
                        dataBadge="peek-status"
                      />
                      <DeliveryBadge
                        delivery={peekItem.delivery}
                        dataBadge="peek-delivery"
                      />
                    </>
                  ) : (
                    <span className="ww-ds-badge ww-ds-tone-muted" data-atlas-badge="peek-status">
                      {formatNodeTypeLabel("note")}
                    </span>
                  )}
                  {(peekItem?.isLocal === false ||
                    peekItem?.originKind === "inherited-parent" ||
                    peekItem?.originKind === "peer-workspace" ||
                    Boolean(peekItem?.owningWorkspacePath)) &&
                  (peekItem?.originWorkspaceName ?? peekItem?.owningWorkspaceName) ? (
                    <span className="ww-ds-badge ww-ds-tone-info" data-home-peek-origin="true">
                      {`Lives in ${peekItem?.originWorkspaceName ?? peekItem?.owningWorkspaceName}`}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="ww-home-peek-close"
                  data-home-peek-close="true"
                  onClick={() => {
                    clearPeekCloseTimer();
                    setPeekState(null);
                  }}
                >
                  {tr("homePeekClose")}
                </button>
              </div>

              <h3 className="ww-home-peek-title" data-atlas-peek-title="true">
                {peekDisplayTitle}
              </h3>

              <p className="ww-home-peek-thesis" data-atlas-peek-thesis="true">
                {peekThesis}
              </p>

              <div className="ww-home-peek-footer">
                {(peekItem?.isLocal === false ||
                  peekItem?.originKind === "inherited-parent" ||
                  peekItem?.originKind === "peer-workspace" ||
                  Boolean(peekItem?.owningWorkspacePath)) &&
                peekItem?.owningWorkspacePath &&
                typeof onJumpToWorkspace === "function" ? (
                  <button
                    type="button"
                    className="ww-home-peek-open"
                    data-atlas-peek-jump={peekItem.owningWorkspacePath}
                    data-atlas-peek-open={peekState.targetId}
                    onClick={() => {
                      const targetId = peekState.targetId;
                      const targetPath = peekItem.owningWorkspacePath!;
                      clearPeekCloseTimer();
                      setPeekState(null);
                      onJumpToWorkspace(targetPath, targetId);
                    }}
                  >
                    {`Open in ${peekItem.originWorkspaceName ?? peekItem.owningWorkspaceName ?? "connected vault"} \u2192`}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ww-home-peek-open"
                    data-atlas-peek-open={peekState.targetId}
                    onClick={() => {
                      const targetId = peekState.targetId;
                      clearPeekCloseTimer();
                      setPeekState(null);
                      onSelectDocument(targetId);
                    }}
                  >
                    {tr("homePeekOpenFull")}
                  </button>
                )}
              </div>
            </aside>
          ) : null}

          {unreadCount > 0 ? (
            <footer className="ww-home-footer">
              <button
                type="button"
                className="ww-home-footer-link"
                data-home-action="open-catchup"
                data-home-unread-count={unreadCount}
                onClick={() => onOpenCatchUp()}
              >
                <span>
                  {unreadCount === 1
                    ? tr("catchUpLinkSingle", { count: unreadCount })
                    : tr("catchUpLink", { count: unreadCount })}
                </span>
                <span aria-hidden="true">{"\u2192"}</span>
              </button>
            </footer>
          ) : null}
        </>
      ) : null}
    </article>
  );
}

export default HomeView;
