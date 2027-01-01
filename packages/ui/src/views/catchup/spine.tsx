/**
 * Quiet Dark-Cockpit Chapter Spine (`src/client/views/catchup/spine.tsx` — `WOS-26` / `WOS-37` /
 * `WOS-60` / `WOS-65`).
 *
 * Implements `D005` §1, `spec-human-ui-and-reading-ergonomics` §2.2, Sprint 3's scalable-navigation
 * upgrades (`WOS-37`), Sprint 6's calm-collapsible default (`D009`), and Sprint 7's three-tier
 * hierarchy (`D010`, `WOS-65`):
 * - Top `Search or ask... · /` trigger pill opening the floating Search Palette, plus a `Home` row
 *   above `Inbox` (renamed from `Catch up` in `D010`) for the canonical `wiki/home.md` story.
 * - `Inbox` row badged *only* for unread, fresh (`baseFreshness !== "stale-base"`) proposals
 *   needing a human call (`D007`, `WOS-48`).
 * - Internal `Blind spots` (`N misses`) rows are retired from primary navigation (`WOS-48`):
 *   readers never see raw `ScopeSelector` globs or miss telemetry counters.
 * - Sentence-case chapters (*Foundations*, *Live systems*, *Decisions*, *Guardrails*,
 *   *Future direction* when non-empty, and *Working notes* when non-empty) obeying the Dark-Cockpit
 *   rule: settled baseline truth wears
 *   zero badges; fresh pending proposals show a 6px accent dot; only non-baseline items show quiet
 *   text. Sprint 7 bubbles that dot onto collapsed parent categories and subcategories and hides
 *   the parent dot the moment it is expanded, so review work is never invisible at rest.
 * - Sprint 7 (`D010`) three-tier geometry: `12.5px` `label-secondary` categories, `12px`
 *   `label-tertiary` subcategories behind a `1px` tree guide, and `12.5px` `label-secondary`
 *   documents behind a second guide. Every tier uses a crisp `12px` `<svg>` stroke chevron instead
 *   of a `10px` Unicode speck.
 * - Sprint 7 (`D010`) navigation state: `"why-we-build"` opens on fresh boots while every other
 *   chapter and topic starts closed; chapters with `<= 1` subcategory flatten their document rows
 *   so readers never click twice; subcategory state keys by `${chapterId}/${topicId}` so
 *   same-named folders never expand together across chapters.
 * - Row labels always resolve through `resolveSpineNavTitle` (`WOS-33`).
 * - The redundant inline `Filter documents` input stays retired; search lives in `/` + `⌘⇧K`.
 * - A `4px` right-edge drag handle resizes the spine smoothly inside `[220, 420]` px
 *   (double-click resets to `268px`), persisted by the shell through `spineWidthPx`.
 * - 1-line Sweeper footer (`● Sweeper · Manual` + `Run`) calling `metabolism.runNow` with a calm
 *   shimmer while running and concise in-place completion (`N new drafts` / `Up to date`, with
 *   full receipt preserved in the tooltip), plus a compact AI trigger opening an inline popover
 *   that toggles `Auto-capture from chats` and picks the `Background AI model` through
 *   `ai.settings.get` / `ai.settings.update` (`D010`).
 */

import {
  type JSX,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AiGlobalSettings,
  AiHandoffActionParams,
  AiHandoffActionResult,
  MetabolismRunNowResult,
  NodeCatalogItem,
  TelemetryCatchUpResult,
  WikiWizAiSettings,
} from "../../contracts.js";
import type { WikiWizSpineProps } from "../../contracts.js";
import {
  clampSpineWidthPx,
  DEFAULT_EXPANDED_TOPIC_IDS,
  formatScopedSpineTopicKey,
  INBOX_NAV_LABEL_EN,
  INBOX_NAV_LABEL_ZH,
  normalizeExpandedIds,
  shouldFlattenSingleSpineTopic,
  SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS,
  toggleExpandedId,
  WIKIWIZ_SPINE_WIDTH_BOUNDS,
} from "../../contracts.js";
import { copyTextToClipboard } from "../../design-system/clipboard.js";
import {
  DocumentOriginPill,
  isNonLocalOrigin,
  type WikiWizSpineChapterId,
} from "../../design-system/index.js";
import {
  buildPendingTargetNodeSet,
  callAiSettingsGet,
  callMetabolismRunNow,
  callTelemetryCatchUp,
  computeSpineAttentionCount,
  groupCatalogIntoSpineChapters,
  type HarvesterRunUiState,
  partitionSpineRowsByTopic,
  resolveHarvesterDotTone,
  resolveExpandedSpineTopicKeys,
  resolveSpineDragWidthPx,
  resolveSpineNudgeWidthPx,
  resolveSweeperFooterText,
  resolveSweeperFooterTooltip,
  sanitizeChromeText,
  SPINE_DEFAULT_WIDTH_PX,
  type SpineChapterTopicLayout,
  type SpineDocumentRowModel,
  type SpineTopicFolderModel,
} from "./model.js";
import { mountCatchUpStyles } from "./styles.js";

/** Keyboard resize step for the focusable spine handle (px). */
const SPINE_KEYBOARD_NUDGE_PX = 16;

const EMPTY_SPINE_TOPIC_LAYOUT: SpineChapterTopicLayout = {
  folders: [],
  unfolderedItems: [],
};

interface SpineDragSession {
  readonly startClientX: number;
  readonly startWidthPx: number;
}

const SPINE_CHAPTER_ZH_TITLES: Readonly<Record<WikiWizSpineChapterId, string>> = {
  "why-we-build": "核心基础",
  "live-systems": "运行系统",
  decisions: "决策",
  guardrails: "护栏",
  "future-direction": "未来方向",
  "working-notes": "工作笔记",
};

/** `D010` crisp `12px` stroke chevron shared by the category and subcategory tiers. */
function SpineChevron(): JSX.Element {
  return (
    <svg
      className="ww-spine-chevron"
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

export interface WikiWizSpineExtendedProps extends WikiWizSpineProps {
  readonly projectSwitcher?: ReactNode;
  /** Opens unified Recent changes timeline (`D019`, zero sidebar badge). */
  readonly onSelectRecentChanges?: () => void;
  /** Highlights the Recent changes row when active in the stage. */
  readonly recentChangesActive?: boolean;
  /** Opens Settings -> Background AI when clicking the Sweeper footer status (`D023` §4). */
  readonly onOpenAiSettings?: () => void;
  /** Optional global AI settings used to render `○ Sweeper · Rules only` when off (`D023`). */
  readonly globalAiSettings?: AiGlobalSettings | null;
  /** Host coding-agent handoff transport mode (`D023` §4, Contract C). */
  readonly codingAgentHandoffMode?: "direct-chat" | "clipboard-prompt";
  /** Optional host clipboard writer used for Sweeper clipboard-prompt fallback (Contract C). */
  readonly copyText?: (text: string) => boolean | Promise<boolean>;
  /** When true, prefer `copyText` before browser clipboard APIs (Contract C). */
  readonly preferHostCopyFirst?: boolean;
  /** Optional direct Sweeper handoff handler bypassing shell `statusNotice` banners (Contract C). */
  readonly onHandoffSweeper?: (params: AiHandoffActionParams) => Promise<AiHandoffActionResult>;
}

export function WikiWizSpine({
  rpc,
  scope,
  activeTarget,
  onSelectTarget,
  onOpenCmdk,
  catalogItems: propCatalogItems,
  catchUpData: propCatchUpData,
  unreadAttentionCount,
  onHarvesterCompleted,
  spineWidthPx,
  onSpineWidthChange,
  expandedChapterIds,
  onToggleChapterId,
  onExpandedChapterIdsChange,
  expandedTopicIds,
  onExpandedTopicIdsChange,
  onToggleTopicId,
  aiSettings: propAiSettings,
  globalAiSettings: propGlobalAiSettings,
  codingAgentHandoffMode,
  copyText,
  preferHostCopyFirst,
  onHandoffSweeper,
  projectSwitcher,
  onSelectRecentChanges,
  recentChangesActive = false,
  onOpenAiSettings,
  locale,
  t,
}: WikiWizSpineExtendedProps): JSX.Element {
  useEffect(() => mountCatchUpStyles(), []);
  const isZh = typeof locale === "string" && locale.toLowerCase().startsWith("zh");

  const [fetchedCatalog, setFetchedCatalog] = useState<readonly NodeCatalogItem[]>([]);
  const [fetchedCatchUp, setFetchedCatchUp] = useState<TelemetryCatchUpResult | null>(null);

  const [harvesterState, setHarvesterState] = useState<HarvesterRunUiState>("idle");
  const [lastRunResult, setLastRunResult] = useState<MetabolismRunNowResult | null>(null);
  const [harvesterError, setHarvesterError] = useState<string | null>(null);
  const [sweeperHandoffStatus, setSweeperHandoffStatus] = useState<"sent" | "copied" | null>(null);
  const mountedRef = useRef<boolean>(true);

  const [fetchedAiSettings, setFetchedAiSettings] = useState<WikiWizAiSettings | null>(null);
  const [fetchedGlobalAi, setFetchedGlobalAi] = useState<AiGlobalSettings | null>(null);

  // `WOS-37` / `WOS-60`: local fallbacks keep the spine fully usable standalone (no shell
  // persistence). Sprint 7 (`D010`) opens only `"why-we-build"`; every topic folder stays closed.
  const [localWidthPx, setLocalWidthPx] = useState<number>(SPINE_DEFAULT_WIDTH_PX);
  const [localExpandedChapterIds, setLocalExpandedChapterIds] =
    useState<readonly string[]>(SPRINT7_DEFAULT_EXPANDED_CHAPTER_IDS);
  const [localExpandedTopicIds, setLocalExpandedTopicIds] =
    useState<readonly string[]>(DEFAULT_EXPANDED_TOPIC_IDS);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragSessionRef = useRef<SpineDragSession | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setSweeperHandoffStatus(null);
  }, [scope.workspacePath]);

  const refreshLocalCatchUp = useCallback(async (): Promise<void> => {
    const params = {
      scopeMode: scope.mode,
      ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
    };
    try {
      const res = await callTelemetryCatchUp(rpc, params);
      if (mountedRef.current) {
        setFetchedCatchUp(res);
      }
    } catch {
      // Optional standalone hydration: shell surfaces workspace-level transport errors.
    }
  }, [rpc, scope.mode, scope.workspacePath]);

  useEffect(() => {
    if (propCatalogItems !== undefined) {
      return;
    }
    let cancelled = false;
    const params = {
      scopeMode: scope.mode,
      ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
      limit: 500,
    };
    void rpc
      .listNodes(params)
      .then((res) => {
        if (!cancelled && mountedRef.current) {
          setFetchedCatalog(res.items);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [propCatalogItems, rpc, scope.mode, scope.workspacePath]);

  useEffect(() => {
    if (propCatchUpData !== undefined) {
      return;
    }
    void refreshLocalCatchUp();
  }, [propCatchUpData, refreshLocalCatchUp]);

  useEffect(() => {
    if (propAiSettings !== undefined || propGlobalAiSettings !== undefined) {
      return;
    }
    let cancelled = false;
    const params =
      scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {};
    if (typeof rpc.getGlobalAiSettings === "function") {
      void rpc
        .getGlobalAiSettings(params)
        .then((res) => {
          if (!cancelled && mountedRef.current) {
            setFetchedGlobalAi(res);
          }
        })
        .catch(() => {});
    }
    void callAiSettingsGet(rpc, params)
      .then((res) => {
        if (!cancelled && mountedRef.current) {
          setFetchedAiSettings(res);
        }
      })
      .catch(() => {
        // Optional standalone hydration: footer defaults calmly to Manual.
      });
    return () => {
      cancelled = true;
    };
  }, [propAiSettings, propGlobalAiSettings, rpc, scope.workspacePath]);

  const effectiveCatalog = propCatalogItems ?? fetchedCatalog;
  const effectiveCatchUp =
    propCatchUpData !== undefined ? propCatchUpData : fetchedCatchUp;
  const effectiveAiSettings = propAiSettings !== undefined ? propAiSettings : fetchedAiSettings;
  const effectiveGlobalAi = propGlobalAiSettings !== undefined ? propGlobalAiSettings : fetchedGlobalAi;

  const attentionCount = useMemo(
    () =>
      computeSpineAttentionCount({
        ...(unreadAttentionCount !== undefined ? { unreadAttentionCount } : {}),
        ...(propCatchUpData !== undefined
          ? { catchUpData: propCatchUpData }
          : fetchedCatchUp !== null
            ? { catchUpData: fetchedCatchUp }
            : {}),
        workspaceSummary: scope.workspaceSummary,
      }),
    [unreadAttentionCount, propCatchUpData, fetchedCatchUp, scope.workspaceSummary],
  );

  const pendingTargetSet = useMemo(
    () => buildPendingTargetNodeSet(effectiveCatchUp),
    [effectiveCatchUp],
  );

  const activeDocNodeId = activeTarget.kind === "doc" ? activeTarget.nodeId : null;

  const chapters = useMemo(
    () =>
      groupCatalogIntoSpineChapters(
        effectiveCatalog,
        pendingTargetSet,
        activeDocNodeId,
      ),
    [effectiveCatalog, pendingTargetSet, activeDocNodeId],
  );

  // Sprint 7 (`D010`) + Sprint 18 (`WOS-193` Theme 11): partition subcategory folders once per
  // chapter so single-topic flattening, singleton folding, scoped expansion keys, and bubbled
  // dots all read the exact same deterministic layout.
  const chapterLayoutById = useMemo(() => {
    const map = new Map<string, SpineChapterTopicLayout>();
    for (const chapter of chapters) {
      map.set(
        chapter.id,
        chapter.items.length === 0
          ? EMPTY_SPINE_TOPIC_LAYOUT
          : partitionSpineRowsByTopic(chapter.items),
      );
    }
    return map;
  }, [chapters]);

  const chapterFoldersById = useMemo(() => {
    const map = new Map<string, readonly SpineTopicFolderModel[]>();
    for (const [chapterId, layout] of chapterLayoutById) {
      map.set(chapterId, layout.folders);
    }
    return map;
  }, [chapterLayoutById]);

  // -------------------------------------------------------------------------
  // Width: shell-controlled when `spineWidthPx` is supplied, otherwise local.
  // -------------------------------------------------------------------------
  const effectiveWidthPx = clampSpineWidthPx(spineWidthPx ?? localWidthPx);

  const commitWidth = useCallback(
    (nextWidthPx: number) => {
      const clamped = clampSpineWidthPx(nextWidthPx);
      if (spineWidthPx === undefined) {
        setLocalWidthPx(clamped);
      }
      onSpineWidthChange?.(clamped);
    },
    [onSpineWidthChange, spineWidthPx],
  );

  const handleResizeMouseDown = useCallback(
    (event: { clientX?: number; button?: number; preventDefault?: () => void }) => {
      if (typeof event.button === "number" && event.button !== 0) {
        return;
      }
      const clientX = typeof event.clientX === "number" ? event.clientX : 0;
      dragSessionRef.current = { startClientX: clientX, startWidthPx: effectiveWidthPx };
      setIsDragging(true);
      event.preventDefault?.();
    },
    [effectiveWidthPx],
  );

  const endResize = useCallback(() => {
    if (dragSessionRef.current === null) {
      return;
    }
    dragSessionRef.current = null;
    setIsDragging(false);
  }, []);

  // Drag tracking lives on `window` so the pointer may leave the 4px handle mid-gesture.
  // Guarded for the offline `node --test` runtime, which provides no `window`.
  useEffect(() => {
    if (!isDragging) {
      return undefined;
    }
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return undefined;
    }
    const handleMove = (event: { clientX?: number }): void => {
      const session = dragSessionRef.current;
      if (session === null) {
        return;
      }
      const clientX = typeof event.clientX === "number" ? event.clientX : session.startClientX;
      commitWidth(
        resolveSpineDragWidthPx(session.startWidthPx, session.startClientX, clientX),
      );
    };
    const handleUp = (): void => {
      endResize();
    };
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [commitWidth, endResize, isDragging]);

  const handleResizeDoubleClick = useCallback(
    (event?: { preventDefault?: () => void }) => {
      event?.preventDefault?.();
      dragSessionRef.current = null;
      setIsDragging(false);
      commitWidth(SPINE_DEFAULT_WIDTH_PX);
    },
    [commitWidth],
  );

  const handleResizeKeyDown = useCallback(
    (event: { key?: string; preventDefault?: () => void; shiftKey?: boolean }) => {
      const key = typeof event.key === "string" ? event.key : "";
      const step = event.shiftKey === true ? SPINE_KEYBOARD_NUDGE_PX * 4 : SPINE_KEYBOARD_NUDGE_PX;
      if (key === "ArrowLeft") {
        event.preventDefault?.();
        commitWidth(resolveSpineNudgeWidthPx(effectiveWidthPx, -step));
        return;
      }
      if (key === "ArrowRight") {
        event.preventDefault?.();
        commitWidth(resolveSpineNudgeWidthPx(effectiveWidthPx, step));
        return;
      }
      if (key === "Home") {
        event.preventDefault?.();
        commitWidth(WIKIWIZ_SPINE_WIDTH_BOUNDS.min);
        return;
      }
      if (key === "End") {
        event.preventDefault?.();
        commitWidth(WIKIWIZ_SPINE_WIDTH_BOUNDS.max);
      }
    },
    [commitWidth, effectiveWidthPx],
  );

  // -------------------------------------------------------------------------
  // `D009` / `D010` expansion state: shell-controlled when supplied. Chapters are keyed by plain
  // chapter id; subcategories are keyed by `${chapterId}/${topicId}` so same-named folders under
  // different chapters never open together.
  // -------------------------------------------------------------------------
  const effectiveExpandedChapterIds = useMemo<ReadonlySet<string>>(
    () =>
      new Set<string>(
        expandedChapterIds === undefined
          ? localExpandedChapterIds
          : normalizeExpandedIds(expandedChapterIds),
      ),
    [expandedChapterIds, localExpandedChapterIds],
  );

  const rawExpandedTopicIds = useMemo<ReadonlySet<string>>(
    () =>
      new Set<string>(
        expandedTopicIds === undefined
          ? normalizeExpandedIds(localExpandedTopicIds)
          : normalizeExpandedIds(expandedTopicIds),
      ),
    [expandedTopicIds, localExpandedTopicIds],
  );

  const effectiveExpandedTopicKeys = useMemo<ReadonlySet<string>>(
    () =>
      resolveExpandedSpineTopicKeys(
        chapters,
        chapterFoldersById,
        rawExpandedTopicIds,
      ),
    [chapters, chapterFoldersById, rawExpandedTopicIds],
  );

  const commitExpandedChapterIds = useCallback(
    (nextIds: readonly string[]) => {
      if (expandedChapterIds === undefined) {
        setLocalExpandedChapterIds(nextIds);
      }
      onExpandedChapterIdsChange?.(nextIds);
    },
    [expandedChapterIds, onExpandedChapterIdsChange],
  );

  const commitExpandedTopicIds = useCallback(
    (nextIds: readonly string[]) => {
      if (expandedTopicIds === undefined) {
        setLocalExpandedTopicIds(nextIds);
      }
      onExpandedTopicIdsChange?.(nextIds);
    },
    [expandedTopicIds, onExpandedTopicIdsChange],
  );

  const handleToggleChapter = useCallback(
    (chapterId: WikiWizSpineChapterId) => {
      if (onToggleChapterId !== undefined) {
        onToggleChapterId(chapterId);
        return;
      }
      commitExpandedChapterIds(
        toggleExpandedId(
          expandedChapterIds ?? localExpandedChapterIds,
          chapterId,
        ),
      );
    },
    [
      commitExpandedChapterIds,
      expandedChapterIds,
      localExpandedChapterIds,
      onToggleChapterId,
    ],
  );

  const handleToggleTopic = useCallback(
    (topicKey: string) => {
      if (onToggleTopicId !== undefined) {
        onToggleTopicId(topicKey);
        return;
      }
      // Write back the fully resolved scoped key set, which also upgrades any legacy unscoped
      // Sprint 6 ids that were still open (`D010`).
      const nextKeys = new Set<string>(effectiveExpandedTopicKeys);
      if (nextKeys.has(topicKey)) {
        nextKeys.delete(topicKey);
      } else {
        nextKeys.add(topicKey);
      }
      commitExpandedTopicIds([...nextKeys]);
    },
    [commitExpandedTopicIds, effectiveExpandedTopicKeys, onToggleTopicId],
  );

  const handleRunSweeper = useCallback(async () => {
    if (harvesterState === "running") {
      return;
    }
    setHarvesterState("running");
    setHarvesterError(null);
    setSweeperHandoffStatus(null);
    const params =
      scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {};

    const planeA = effectiveGlobalAi?.capabilities?.planeA;
    const rpcHandoff = rpc.handoffAiAction;
    const handoffDispatch =
      planeA === "coding-agent-handoff"
        ? typeof onHandoffSweeper === "function"
          ? onHandoffSweeper
          : typeof rpcHandoff === "function"
            ? (p: AiHandoffActionParams) => rpcHandoff(p)
            : null
        : null;

    if (handoffDispatch !== null) {
      const rawProjectName =
        scope.workspaceSummary?.name ??
        (scope.workspacePath
          ? scope.workspacePath.split(/[/\\]+/u).filter(Boolean).pop()
          : undefined) ??
        "";
      const projectName = sanitizeChromeText(rawProjectName) || "this project";
      const workspaceSuffix =
        scope.workspacePath !== undefined ? ` (workspace: ${scope.workspacePath})` : "";
      const handoffParams: AiHandoffActionParams = {
        action: "run-sweeper",
        skillName: "wikiwiz-sweep",
        target: "new",
        ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
        prompt: `/wikiwiz-sweep\nAudit recent sessions and the knowledge base for ${projectName}${workspaceSuffix} (contradictions, duplicate notes, stale specs, promoted notes to archive, and Home story drift) and stage clean updates via proposals_submit.`,
      };
      try {
        const res = await handoffDispatch(handoffParams);
        if (!mountedRef.current) {
          return;
        }
        const sentDirectly =
          codingAgentHandoffMode !== "clipboard-prompt" &&
          res?.dispatched === true &&
          res?.mode !== "clipboard-fallback" &&
          res?.mode !== "unsupported";
        if (sentDirectly) {
          setSweeperHandoffStatus("sent");
          setHarvesterState("completed");
          return;
        }
        const promptToCopy = res?.copyablePrompt ?? handoffParams.prompt;
        const effectiveCopyText =
          copyText ??
          (typeof rpc.copyText === "function"
            ? async (text: string): Promise<boolean> => {
                const copyRes = await rpc.copyText!({ text });
                return copyRes.copied === true;
              }
            : undefined);
        const copied = await copyTextToClipboard(promptToCopy, {
          hostCopyText: effectiveCopyText,
          preferHostFirst: preferHostCopyFirst,
        });
        if (!mountedRef.current) {
          return;
        }
        if (copied) {
          setSweeperHandoffStatus("copied");
          setHarvesterState("completed");
          return;
        }
        setHarvesterError(
          isZh ? "无法复制清扫器提示词" : "Unable to copy sweeper prompt",
        );
        setHarvesterState("error");
        return;
      } catch (err) {
        if (!mountedRef.current) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        setHarvesterError(
          sanitizeChromeText(message) || (isZh ? "清扫未能完成" : "Unable to complete sweep"),
        );
        setHarvesterState("error");
        return;
      }
    }

    try {
      const result = await callMetabolismRunNow(rpc, params);
      if (!mountedRef.current) {
        return;
      }
      setLastRunResult(result);
      setHarvesterState("completed");
      if (propCatchUpData === undefined) {
        await refreshLocalCatchUp();
      }
      await onHarvesterCompleted?.(result);
    } catch (err) {
      if (!mountedRef.current) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      setHarvesterError(
        sanitizeChromeText(message) || (isZh ? "清扫未能完成" : "Unable to complete sweep"),
      );
      setHarvesterState("error");
    }
  }, [
    codingAgentHandoffMode,
    copyText,
    effectiveGlobalAi?.capabilities?.planeA,
    harvesterState,
    isZh,
    onHandoffSweeper,
    onHarvesterCompleted,
    preferHostCopyFirst,
    propCatchUpData,
    refreshLocalCatchUp,
    rpc,
    scope.workspacePath,
    scope.workspaceSummary?.name,
  ]);

  const selectTargetAndClosePopover = useCallback(
    (target: Parameters<WikiWizSpineProps["onSelectTarget"]>[0]) => {
      onSelectTarget(target);
    },
    [onSelectTarget],
  );

  const rulesOnly = useMemo(() => {
    if (effectiveGlobalAi) {
      return effectiveGlobalAi.source === "off" || effectiveGlobalAi.capabilities?.planeA === "rules-only";
    }
    if (effectiveAiSettings) {
      return effectiveAiSettings.autoCaptureEnabled === false || effectiveAiSettings.effectiveModel === null;
    }
    return false;
  }, [effectiveGlobalAi, effectiveAiSettings]);

  const rawSweeperSchedule = effectiveCatchUp?.sweeperSchedule ?? null;
  const sweeperSchedule = useMemo(() => {
    if (
      rawSweeperSchedule !== null &&
      rawSweeperSchedule.scheduled &&
      rawSweeperSchedule.localScheduleLabel === "Auto" &&
      effectiveGlobalAi?.autoReviewFinishedChats === false
    ) {
      return {
        ...rawSweeperSchedule,
        localScheduleLabel: "Manual",
        scheduled: false,
      };
    }
    return rawSweeperSchedule;
  }, [rawSweeperSchedule, effectiveGlobalAi?.autoReviewFinishedChats]);
  const latestHarvesterRun =
    lastRunResult?.run ?? effectiveCatchUp?.latestHarvesterRun ?? null;
  const dotTone = resolveHarvesterDotTone(harvesterState, latestHarvesterRun);
  const footerLineText =
    sweeperHandoffStatus === "sent"
      ? isZh
        ? "已发送至对话"
        : "Sent to chat"
      : sweeperHandoffStatus === "copied"
        ? isZh
          ? "已复制提示词"
          : "Prompt copied"
        : resolveSweeperFooterText({
            uiState: harvesterState,
            lastRunResult,
            sweeperSchedule,
            rulesOnly,
            isZh,
          });
  const footerTooltipText =
    sweeperHandoffStatus === "sent"
      ? isZh
        ? "已将清扫器提示发送至编程助手对话 · 新草稿将自动出现在收件箱"
        : "Sweeper prompt sent to your coding assistant chat · New drafts will appear in Inbox automatically"
      : sweeperHandoffStatus === "copied"
        ? isZh
          ? "已复制 /wikiwiz-sweep 提示词 · 粘贴到编程助手对话中即可运行清扫器"
          : "Copied /wikiwiz-sweep prompt · Paste into your coding assistant chat to run Sweeper"
        : resolveSweeperFooterTooltip({
            uiState: harvesterState,
            lastRunResult,
            sweeperSchedule,
            rulesOnly,
            isZh,
            error: harvesterError,
          });

  const isPrimerActive = activeTarget.kind === "primer" && !recentChangesActive;
  const isCatchUpActive = activeTarget.kind === "catchup" && !recentChangesActive;

  const pendingDotLabel = isZh ? "待审提案" : "Pending proposal";

  /** One document row (`D010` level 3): quiet label, optional status text, fresh-proposal dot. */
  const renderDocRow = (row: SpineDocumentRowModel): JSX.Element => {
    const isActive = activeDocNodeId === row.nodeId;
    const nonLocal = isNonLocalOrigin(row.originKind);
    const showSignals =
      row.subtleStatusText !== null || row.hasPendingProposal || nonLocal;
    return (
      <button
        key={row.nodeId}
        type="button"
        className="ww-spine-doc-row"
        data-spine-doc={row.nodeId}
        data-active={isActive ? "true" : "false"}
        data-settled-baseline={row.settledBaseline ? "true" : "false"}
        aria-current={isActive ? "page" : undefined}
        title={row.displayTitle}
        onClick={() => selectTargetAndClosePopover({ kind: "doc", nodeId: row.nodeId })}
      >
        <span className="ww-spine-doc-label">{row.navTitle}</span>
        {showSignals ? (
          <span className="ww-spine-doc-signals">
            {row.subtleStatusText !== null ? (
              <span
                className="ww-spine-doc-status"
                data-spine-doc-status={row.subtleStatusText}
                title={row.subtleStatusText}
              >
                {row.subtleStatusText}
              </span>
            ) : null}
            {row.hasPendingProposal ? (
              <span
                className="ww-spine-proposal-dot"
                data-spine-proposal-dot="true"
                aria-label={pendingDotLabel}
                title={pendingDotLabel}
              />
            ) : null}
            {nonLocal ? (
              <DocumentOriginPill
                t={t}
                originKind={row.originKind}
                originWorkspaceName={row.originWorkspaceName}
                variant="row"
              />
            ) : null}
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <aside
      className="ww-spine"
      data-wikiwiz-spine="true"
      data-spine-resizing={isDragging ? "true" : "false"}
      data-spine-width-px={effectiveWidthPx}
      style={{ "--ww-spine-width": `${effectiveWidthPx}px` }}
      aria-label={isZh ? "知识章节" : "Knowledge chapters"}
    >
      <div className="ww-spine-top">
        {projectSwitcher ?? null}
        <button
          type="button"
          className="ww-spine-cmdk-trigger"
          data-spine-action="open-cmdk"
          onClick={() => onOpenCmdk()}
        >
          <span className="ww-spine-cmdk-label">
            {isZh ? "搜索或提问..." : "Search or ask..."}
          </span>
          <span className="ww-spine-cmdk-shortcut" aria-hidden="true">
            {" · /"}
          </span>
        </button>

        <button
          type="button"
          className="ww-spine-nav-row"
          data-spine-target="primer"
          data-active={isPrimerActive ? "true" : "false"}
          aria-current={isPrimerActive ? "page" : undefined}
          onClick={() => selectTargetAndClosePopover({ kind: "primer" })}
        >
          <span>{isZh ? "主页" : "Home"}</span>
        </button>

        <button
          type="button"
          className="ww-spine-nav-row"
          data-spine-target="catchup"
          data-active={isCatchUpActive ? "true" : "false"}
          aria-current={isCatchUpActive ? "page" : undefined}
          onClick={() => selectTargetAndClosePopover({ kind: "catchup" })}
        >
          <span>{isZh ? INBOX_NAV_LABEL_ZH : INBOX_NAV_LABEL_EN}</span>
          {attentionCount > 0 ? (
            <span
              className="ww-spine-count-pill ww-tabular-nums"
              data-spine-catchup-badge="true"
            >
              {attentionCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          className="ww-spine-nav-row"
          data-spine-target="recent-changes"
          data-active={recentChangesActive ? "true" : "false"}
          aria-current={recentChangesActive ? "page" : undefined}
          onClick={() => onSelectRecentChanges?.()}
        >
          <span>{isZh ? "最近变更" : "Recent changes"}</span>
        </button>
      </div>

      <nav className="ww-spine-scroll" aria-label={isZh ? "章节" : "Chapters"}>
        {chapters.map((chapter) => {
          const isExpanded = effectiveExpandedChapterIds.has(chapter.id);
          const layout = chapterLayoutById.get(chapter.id) ?? EMPTY_SPINE_TOPIC_LAYOUT;
          const folders = layout.folders;
          const unfolderedItems = layout.unfolderedItems;
          // `D010` + `WOS-193`: flatten when a chapter has at most one subcategory and no
          // unfoldered siblings, or when every row folded out of singleton topics.
          const isFlattened =
            folders.length === 0 ||
            (unfolderedItems.length === 0 && shouldFlattenSingleSpineTopic(folders.length));
          const flattenedItems =
            folders.length === 0 ? unfolderedItems : (folders[0]?.items ?? []);
          const chapterHasPending = chapter.items.some((item) => item.hasPendingProposal);
          const chapterLabel = isZh
            ? (SPINE_CHAPTER_ZH_TITLES[chapter.id] ?? chapter.title)
            : chapter.title;
          return (
            <section
              key={chapter.id}
              className="ww-spine-group"
              data-spine-chapter={chapter.id}
              data-spine-chapter-expanded={isExpanded ? "true" : "false"}
              aria-label={chapterLabel}
            >
              <button
                type="button"
                className="ww-spine-chapter-toggle"
                data-spine-chapter-toggle={chapter.id}
                aria-expanded={isExpanded}
                onClick={() => handleToggleChapter(chapter.id)}
              >
                <span className="ww-spine-chapter-caret" aria-hidden="true">
                  <SpineChevron />
                </span>
                <span className="ww-spine-chapter-label">{chapterLabel}</span>
                {!isExpanded && chapterHasPending ? (
                  <span
                    className="ww-spine-proposal-dot"
                    data-spine-chapter-proposal-dot="true"
                    aria-label={pendingDotLabel}
                    title={pendingDotLabel}
                  />
                ) : null}
                <span
                  className="ww-spine-chapter-count ww-tabular-nums"
                  data-spine-chapter-count={chapter.items.length}
                >
                  {chapter.items.length}
                </span>
              </button>

              {isExpanded ? (
                <div
                  className="ww-spine-chapter-list"
                  data-spine-chapter-list={chapter.id}
                  data-spine-chapter-flattened={isFlattened ? "true" : "false"}
                >
                  {chapter.items.length === 0 ? (
                    <span className="ww-spine-empty-chapter">
                      {isZh ? "暂无文档" : "No documents yet"}
                    </span>
                  ) : isFlattened ? (
                    flattenedItems.map((row) => renderDocRow(row))
                  ) : (
                    <>
                      {folders.map((folder) => {
                        const topicKey = formatScopedSpineTopicKey(chapter.id, folder.topicId);
                        const isFolderExpanded = effectiveExpandedTopicKeys.has(topicKey);
                        const folderHasPending = folder.items.some(
                          (item) => item.hasPendingProposal,
                        );
                        return (
                          <div
                            key={topicKey}
                            className="ww-spine-topic"
                            data-spine-topic={folder.topicId}
                            data-spine-topic-key={topicKey}
                          >
                            <button
                              type="button"
                              className="ww-spine-topic-toggle"
                              data-spine-topic-toggle={folder.topicId}
                              data-spine-topic-toggle-key={topicKey}
                              data-spine-topic-label={folder.label}
                              data-spine-topic-expanded={isFolderExpanded ? "true" : "false"}
                              aria-expanded={isFolderExpanded}
                              onClick={() => handleToggleTopic(topicKey)}
                            >
                              <span className="ww-spine-topic-caret" aria-hidden="true">
                                <SpineChevron />
                              </span>
                              <span className="ww-spine-topic-label">{folder.label}</span>
                              {!isFolderExpanded && folderHasPending ? (
                                <span
                                  className="ww-spine-proposal-dot"
                                  data-spine-topic-proposal-dot="true"
                                  aria-label={pendingDotLabel}
                                  title={pendingDotLabel}
                                />
                              ) : null}
                              <span
                                className="ww-spine-topic-count ww-tabular-nums"
                                data-spine-topic-count={folder.items.length}
                              >
                                {folder.items.length}
                              </span>
                            </button>

                            {isFolderExpanded ? (
                              <div
                                className="ww-spine-topic-items"
                                data-spine-topic-items={folder.topicId}
                              >
                                {folder.items.map((row) => renderDocRow(row))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                      {unfolderedItems.map((row) => renderDocRow(row))}
                    </>
                  )}
                </div>
              ) : null}
            </section>
          );
        })}
      </nav>

      <footer
        className="ww-spine-footer"
        data-spine-harvester="true"
        data-spine-sweeper="true"
        data-harvester-state={harvesterState}
        data-sweeper-rules-only={rulesOnly ? "true" : "false"}
        data-sweeper-handoff-status={sweeperHandoffStatus ?? undefined}
        aria-busy={harvesterState === "running"}
        title={harvesterError ?? undefined}
      >
        <button
          type="button"
          className="ww-spine-footer-status ww-spine-footer-status-btn"
          data-spine-action="open-ai-settings"
          role="status"
          title={footerTooltipText}
          aria-label={
            isZh
              ? `${footerLineText}，点击打开后台 AI 设置`
              : `${footerLineText}, open Background AI settings`
          }
          onClick={() => onOpenAiSettings?.()}
        >
          <span
            className="ww-spine-harvester-dot"
            data-harvester-dot={dotTone}
            aria-hidden="true"
          >
            {rulesOnly && harvesterState === "idle" ? "○" : "●"}
          </span>
          <span className="ww-spine-footer-text"> {footerLineText}</span>
        </button>

        <span className="ww-spine-footer-actions">
          <button
            type="button"
            className="ww-spine-run-btn"
            data-spine-action="run-harvester"
            title={
              isZh
                ? "审阅近期对话并检查文档中的冲突、重复笔记与过期规范"
                : "Review recent chats and audit docs for contradictions, duplicates, and drift"
            }
            disabled={
              harvesterState === "running" ||
              (scope.workspaceSummary !== null &&
                scope.workspaceSummary !== undefined &&
                scope.workspaceSummary.commitSha === null &&
                scope.workspaceSummary.nodeCount === 0 &&
                scope.workspaceSummary.inheritedNodeCount === 0 &&
                scope.workspaceSummary.pendingProposalCount === 0 &&
                effectiveCatalog.length === 0 &&
                effectiveCatchUp === null)
            }
            onClick={() => {
              void handleRunSweeper();
            }}
          >
            {harvesterState === "error"
              ? isZh
                ? "重试"
                : "Retry"
              : isZh
                ? "运行"
                : "Run"}
          </button>
        </span>
      </footer>

      <div
        className="ww-spine-resize-handle"
        data-spine-resize-handle="true"
        role="separator"
        aria-orientation="vertical"
        aria-label={isZh ? "调整章节栏宽度" : "Resize chapters"}
        aria-valuenow={effectiveWidthPx}
        aria-valuemin={220}
        aria-valuemax={420}
        tabIndex={0}
        onMouseDown={handleResizeMouseDown}
        onMouseUp={endResize}
        onDoubleClick={handleResizeDoubleClick}
        onKeyDown={handleResizeKeyDown}
      />
    </aside>
  );
}

export const CatchUpSpine = WikiWizSpine;

export default WikiWizSpine;
