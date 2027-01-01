/**
 * Floating Search & Cited Answer Palette — Search & Command / Cited Answer
 * (`src/client/views/cmdk/index.tsx`, `WOS-30`, `WOS-37`, `D005` §4).
 *
 * One zero-pixel-at-rest overlay with two modes:
 * - **Search & command (default):** an empty query is a **quiet action launcher** that lists only
 *   the 3 non-document quick actions (*New working note*, *Switch to System flow*,
 *   *Run Harvester now*) with zero preview rows (`D009`). Typing renders instant grouped results
 *   over `catalogItems` (*Foundations*, *Live systems*, *Decisions*, *Guardrails*,
 *   *Future direction*) plus quick
 *   actions, with a gliding `ArrowUp`/`ArrowDown` selection highlight and `Enter` to execute.
 *   Typing also debounces (`80ms`) a `nodes.list` full-text query so SQLite FTS5 **body**
 *   matches surface as *Matching passages* rows with their 1-line `snippet` under the title.
 * - **Cited answer (`Tab` or a `?` question):** calls `search.askCited` and renders
 *   deterministic grounded sentences with `[1]` `[2]` citation chips; hovering or
 *   focusing a chip (or its source row) highlights the exact sentence it supports. When the
 *   receipt reports `synthesisMode: "passages-only"` (no active model route) the palette
 *   renders the honest *Matching passages (model offline)* source cards instead of pretending
 *   to synthesize an answer.
 *
 * Guardrails:
 * - Styled exclusively with DSH `--dsw-alias-*` tokens (rendered declaratively inside the
 *   view, never injected at outer script scope).
 * - Zero runtime imports of any DSH client-UI primitive package or any `node:*` built-in
 *   (`landmine-dsh-client-lazy-cjs-and-ui-primitives-ban`).
 * - Mount props are the upstream-locked `CmdkPaletteProps` (`WOS-33`); this view never
 *   mutates shared contracts. Because the shell does not always pre-open the palette, the
 *   palette owns the global `/` and `Mod+Shift+K` listener itself and treats it as an internal
 *   open request layered over the shell-controlled `open` prop (`WOS-37`).
 */

import {
  createElement,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { copyTextToClipboard, type HostCopyTextFn } from "../../design-system/clipboard.js";
import { isImeComposingEvent } from "../../design-system/keyboard.js";
import {
  cleanDisplayTitle,
  describeCertification,
  formatNodeTypeLabel,
  spineChapterForNode,
  WIKIWIZ_SPINE_CHAPTERS,
} from "../../design-system/human-labels.js";
import type {
  AiChatHandoffPayload,
  AiHandoffActionResult,
  CitedAnswerSentence,
  CitedSourceSpan,
  NodeCatalogItem,
  SearchAskCitedResult,
} from "../../contracts.js";
import type {
  CmdkPaletteMode,
  CmdkPaletteProps,
  WikiWizDraftSeed,
} from "../../contracts.js";
import { WikiWizRpcClientError } from "../../contracts.js";
import { createCmdkTranslator, type CmdkTranslateFn } from "./locales.js";
import {
  CMDK_DEBOUNCE_MS,
  CMDK_FTS_RESULT_LIMIT,
  dedupePassageMatches,
  isConnectedHit,
  isPaletteShortcut,
  isPassagesOnly,
  mergeConnectedSearchHits,
  normalizeFtsSnippet,
  type PaletteShortcutEvent,
  resolveAskChatHandoff,
  resolveConnectedWorkspaceLabel,
  resolveSynthesisMode,
} from "./model.js";
import {
  CMDK_GROUP_HEADING_HEIGHT_PX,
  CMDK_PASSAGE_ROW_HEIGHT_PX,
  CMDK_ROW_HEIGHT_PX,
  CMDK_STYLE_TAG_ATTRIBUTE,
  CMDK_VIEW_CSS,
} from "./styles.js";

/** Group order aligned with `WIKIWIZ_SPINE_CHAPTERS` reading priority. */
const DOC_GROUP_ORDER = [
  "why-we-build",
  "live-systems",
  "decisions",
  "guardrails",
  "future-direction",
] as const;

/** Maximum document rows rendered per chapter group while searching. */
const DOCS_PER_GROUP_LIMIT = 5;

/** Maximum cited sentences requested from `search.askCited`. */
const ASK_CITED_LIMIT = 4;

type DocGroupId = (typeof DOC_GROUP_ORDER)[number];

type PaletteRowKind = "action" | "document";

export interface CmdkPaletteComponentProps extends CmdkPaletteProps {
  /** 1-click jump to the owning project for cross-vault search & ask hits (`D021` §3). */
  readonly onJumpToWorkspace?: (workspacePath: string, nodeId?: string) => void;
  /** Optional Plane B `Ask in chat →` handoff handler (`D023` §1). */
  readonly onHandoffAction?: (
    handoff: AiChatHandoffPayload,
  ) => void | AiHandoffActionResult | Promise<AiHandoffActionResult | void>;
  /** Optional host-native or host-RPC clipboard bridge (`WOS-212`). */
  readonly copyText?: HostCopyTextFn;
  /** Prefer `copyText` ahead of browser Clipboard APIs (e.g. VS Code Webviews). */
  readonly preferHostCopyFirst?: boolean;
  /** Host delivery mode for chat handoffs (`"direct-chat"` vs explicit `"clipboard-prompt"`). */
  readonly codingAgentHandoffMode?: "direct-chat" | "clipboard-prompt";
  /** Human project display name for explicit prompt-copy guidance. */
  readonly projectName?: string;
}

interface PaletteRow {
  readonly kind: PaletteRowKind;
  /** Stable DOM/test id (`action:<id>` or `doc:<nodeId>`). */
  readonly id: string;
  readonly title: string;
  readonly hint?: string;
  readonly meta?: string;
  /** Quiet owning-project badge (`<Project> ↗`) for cross-vault hits (`D021` §3). */
  readonly originBadge?: string;
  readonly isConnected?: boolean;
  readonly owningWorkspacePath?: string;
  /** `WOS-37`: 1-line SQLite FTS5 body match rendered under the row title. */
  readonly snippet?: string;
  /** `WOS-37`: visual variant (`"passage"` renders title over snippet at a taller fixed height). */
  readonly variant?: "passage";
  /** Fixed row height override so the gliding highlight still lands on whole rows. */
  readonly heightPx?: number;
  readonly run: () => void;
}

interface PaletteSection {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly PaletteRow[];
}

interface PaletteLayoutEntry {
  readonly kind: "heading" | "row";
  readonly sectionId: string;
  readonly label: string;
  /** Pixel offset of this entry from the top of the scrolled list. */
  readonly top: number;
  /** Flat selectable-row index (`0`-based) for `kind === "row"`. */
  readonly rowIndex?: number;
}

/** Chapter heading copy shared with the reader spine (`WIKIWIZ_SPINE_CHAPTERS`), localized via `tr`. */
function groupLabel(group: DocGroupId, tr: CmdkTranslateFn): string {
  switch (group) {
    case "why-we-build":
      return tr("groupWhyWeBuild");
    case "live-systems":
      return tr("groupLiveSystems");
    case "decisions":
      return tr("groupDecisions");
    case "guardrails":
      return tr("groupGuardrails");
    case "future-direction":
      return tr("groupFutureDirection");
  }
  for (const chapter of WIKIWIZ_SPINE_CHAPTERS) {
    if (chapter.id === group) {
      return chapter.title;
    }
  }
  return group;
}

function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

/** A leading `?` marks an ask intent (`submitting a ? question`). */
function askIntentQuery(trimmed: string): string {
  return trimmed.startsWith("?") ? trimmed.slice(1).trim() : trimmed;
}

function documentScore(item: NodeCatalogItem, normalizedQuery: string, tokens: readonly string[]): number | null {
  const title = item.title.toLowerCase();
  const nodeId = item.id.toLowerCase();
  const type = item.type.toLowerCase();
  const haystack = `${title} ${nodeId} ${type} ${item.l0Signature?.toLowerCase() ?? ""}`;
  for (const token of tokens) {
    if (!haystack.includes(token)) {
      return null;
    }
  }
  const phrase = normalizedQuery;
  if (title === phrase || nodeId === phrase) {
    return 120;
  }
  if (title.startsWith(phrase)) {
    return 100;
  }
  if (title.includes(phrase)) {
    return 70;
  }
  if (nodeId.includes(phrase)) {
    return 50;
  }
  if (type.includes(phrase)) {
    return 30;
  }
  return 20;
}

function matchesTokens(text: string, tokens: readonly string[]): boolean {
  const haystack = text.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function sourceMetaLabel(source: CitedSourceSpan): string {
  return `${formatNodeTypeLabel(source.type)} · ${describeCertification(source.status).label}`;
}

function formatPaletteDocTitle(rawTitle: string): string {
  const { codeTag, headline } = cleanDisplayTitle(rawTitle);
  const joined = codeTag ? `${codeTag}: ${headline}` : headline;
  return joined.replace(/`([^`]+)`/gu, "$1").trim();
}

function cleanCmdkProse(raw: string): string {
  const codeTokens: string[] = [];
  const masked = raw
    .replace(/\[\[([^\]]+)\]\]/gu, "$1")
    .replace(/``([\s\S]*?)``|`([^`]+)`/gu, (_m, dbl: string | undefined, sgl: string | undefined) => {
      const token = `\uE000${codeTokens.length}\uE001`;
      codeTokens.push(dbl ?? sgl ?? "");
      return token;
    });
  const stripped = masked
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/\*\*\*([\s\S]*?)\*\*\*/gu, "$1")
    .replace(/\*\*([\s\S]*?)\*\*/gu, "$1")
    .replace(/\*([^\s*](?:[^*]*?[^\s*])?)\*/gu, "$1");
  return stripped
    .replace(/\uE000(\d+)\uE001/gu, (_m, idxStr: string) => codeTokens[Number.parseInt(idxStr, 10)] ?? "")
    .replace(/\s*\u2014\s*/gu, " · ")
    .trim();
}

/**
 * Builds the flat selectable-row list plus a positioned layout so the gliding highlight
 * lands on whole rows regardless of interleaved group headings.
 */
function buildLayout(sections: readonly PaletteSection[]): {
  readonly entries: readonly PaletteLayoutEntry[];
  readonly rows: readonly PaletteRow[];
} {
  const entries: PaletteLayoutEntry[] = [];
  const rows: PaletteRow[] = [];
  let top = 0;
  for (const section of sections) {
    if (section.rows.length === 0) {
      continue;
    }
    entries.push({
      kind: "heading",
      sectionId: section.id,
      label: section.label,
      top,
    });
    top += CMDK_GROUP_HEADING_HEIGHT_PX;
    for (const row of section.rows) {
      entries.push({
        kind: "row",
        sectionId: section.id,
        label: section.label,
        top,
        rowIndex: rows.length,
      });
      rows.push(row);
      top += row.heightPx ?? CMDK_ROW_HEIGHT_PX;
    }
  }
  return { entries, rows };
}

function escapeRegExpToken(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const CMDK_HIGHLIGHT_STOPWORDS = new Set([
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

function renderHighlightedSnippet(snippet: string, rawQuery: string) {
  const rawTokens = rawQuery
    .trim()
    .split(/[\s-]+/u)
    .map((t) => t.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ""))
    .filter((t) => t.length >= 2);
  const contentTokens = rawTokens.filter((t) => !CMDK_HIGHLIGHT_STOPWORDS.has(t.toLowerCase()));
  const tokens = (contentTokens.length > 0 ? contentTokens : rawTokens).sort(
    (a, b) => b.length - a.length,
  );
  if (tokens.length === 0 || snippet.length === 0) {
    return snippet;
  }
  const pattern = new RegExp(`(${tokens.map(escapeRegExpToken).join("|")})`, "giu");
  const parts = snippet.split(pattern);
  if (parts.length <= 1) {
    return snippet;
  }
  const lowerSet = new Set(tokens.map((t) => t.toLowerCase()));
  return parts.map((part, idx) =>
    lowerSet.has(part.toLowerCase()) ? (
      <mark key={idx} className="ww-cmdk-snippet-mark">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

type HandoffStatus = "idle" | "sending" | "sent" | "manual-prompt" | "copied";

const CMDK_COPY_RESET_MS = 1800;

export function CmdkPalette({
  open,
  onClose,
  rpc,
  scope,
  catalogItems,
  locale,
  t,
  initialQuery,
  initialMode,
  onSelectDocument,
  onJumpToWorkspace,
  onHandoffAction,
  copyText,
  preferHostCopyFirst,
  codingAgentHandoffMode,
  projectName,
  onSwitchCanvasMode,
  onCreateScratchNote,
  onRunHarvesterNow,
}: CmdkPaletteComponentProps): JSX.Element | null {
  const tr = useMemo<CmdkTranslateFn>(() => createCmdkTranslator(t, locale), [t, locale]);

  const [shortcutOpen, setShortcutOpen] = useState<boolean>(false);
  const [query, setQuery] = useState<string>(initialQuery ?? "");
  const [mode, setMode] = useState<CmdkPaletteMode>(initialMode ?? "search");
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [askResult, setAskResult] = useState<SearchAskCitedResult | null>(null);
  const [askLoading, setAskLoading] = useState<boolean>(false);
  const [askError, setAskError] = useState<{ code: string; message: string } | null>(null);
  const [askNonce, setAskNonce] = useState<number>(0);
  const [highlightedCitation, setHighlightedCitation] = useState<number | null>(null);
  const [handoffStatus, setHandoffStatus] = useState<HandoffStatus>("idle");
  const [manualPromptText, setManualPromptText] = useState<string | null>(null);
  const [promptPreviewOpen, setPromptPreviewOpen] = useState<boolean>(false);
  // `WOS-37`: debounced `nodes.list` FTS5 body matches while typing.
  const [passageMatches, setPassageMatches] = useState<readonly NodeCatalogItem[]>([]);

  const requestRef = useRef<AbortController | null>(null);
  const seedRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const promptPreRef = useRef<HTMLPreElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const visible = open || shortcutOpen;
  const trimmedQuery = query.trim();
  const isAskIntent = trimmedQuery.startsWith("?");
  const askQuery = askIntentQuery(trimmedQuery);
  const showAsk = mode === "ask";

  const closePalette = useCallback(() => {
    requestRef.current?.abort();
    setShortcutOpen(false);
    setMode("search");
    setAskResult(null);
    setAskError(null);
    setAskLoading(false);
    setHighlightedCitation(null);
    setHandoffStatus("idle");
    setManualPromptText(null);
    setPromptPreviewOpen(false);
    setActiveIndex(0);
    onClose();
  }, [onClose]);

  const openSearchOrConnectedHit = useCallback(
    (nodeId: string, isConnected: boolean, owningWorkspacePath?: string) => {
      const targetPath = owningWorkspacePath?.trim();
      if (isConnected && targetPath && typeof onJumpToWorkspace === "function") {
        onJumpToWorkspace(targetPath, nodeId);
      } else {
        onSelectDocument(nodeId);
      }
      closePalette();
    },
    [closePalette, onJumpToWorkspace, onSelectDocument],
  );

  const copyExplicitPrompt = useCallback(
    async (promptToCopy: string): Promise<void> => {
      const copied = await copyTextToClipboard(promptToCopy, {
        hostCopyText: copyText,
        preferHostFirst: preferHostCopyFirst,
        fallbackSelectElement: promptPreRef.current,
      });
      if (!copied) {
        return;
      }
      setHandoffStatus("copied");
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setHandoffStatus((prev) => (prev === "copied" ? "manual-prompt" : prev));
      }, CMDK_COPY_RESET_MS);
    },
    [copyText, preferHostCopyFirst],
  );

  const triggerHandoff = useCallback(
    async (payload: AiChatHandoffPayload) => {
      setHandoffStatus("sending");
      const showManualFallback = (promptText: string): void => {
        // Never overwrite the user's clipboard silently; reveal explicit Copy + View controls.
        setManualPromptText(promptText);
        setHandoffStatus("manual-prompt");
      };
      try {
        if (typeof onHandoffAction === "function") {
          const outcome = await Promise.resolve(onHandoffAction(payload));
          if (outcome && typeof outcome === "object") {
            if (outcome.mode === "clipboard-fallback" || !outcome.dispatched) {
              showManualFallback(outcome.copyablePrompt ?? payload.prompt);
              return;
            }
            setHandoffStatus("sent");
            return;
          }
          setHandoffStatus("sent");
          return;
        }
        if (typeof rpc.handoffAiAction === "function") {
          const outcome = await rpc.handoffAiAction({
            action: payload.action,
            prompt: payload.prompt,
            ...(payload.workspacePath !== undefined ? { workspacePath: payload.workspacePath } : {}),
            ...(payload.skillName !== undefined ? { skillName: payload.skillName } : {}),
            ...(payload.contextMarkdown !== undefined
              ? { contextMarkdown: payload.contextMarkdown }
              : {}),
            ...(payload.citedNodeIds !== undefined ? { citedNodeIds: payload.citedNodeIds } : {}),
          });
          if (outcome.mode === "clipboard-fallback" || !outcome.dispatched) {
            showManualFallback(outcome.copyablePrompt ?? payload.prompt);
            return;
          }
          setHandoffStatus("sent");
          return;
        }
      } catch {
        // Fall through cleanly to explicit manual prompt controls without touching the clipboard.
      }
      showManualFallback(payload.prompt);
    },
    [onHandoffAction, rpc],
  );

  // Seed query/mode from the shell whenever the palette becomes visible or the shell
  // re-triggers it with a new `initialQuery` / `initialMode`.
  useEffect(() => {
    if (!visible) {
      seedRef.current = null;
      return;
    }
    const seedKey = `${initialMode ?? "search"}\u0000${initialQuery ?? ""}`;
    if (seedRef.current === seedKey) {
      return;
    }
    seedRef.current = seedKey;
    setQuery(initialQuery ?? "");
    setMode(initialMode ?? "search");
    setAskResult(null);
    setAskError(null);
    setAskLoading(false);
    setHighlightedCitation(null);
    setHandoffStatus("idle");
    setManualPromptText(null);
    setPromptPreviewOpen(false);
    setActiveIndex(0);
    // Defer focus past the current keystroke event (`/` shortcut) so Chromium/host dispatch never
    // inserts the triggering slash into the freshly focused search input (`WOS-145`).
    const raf = globalThis.requestAnimationFrame;
    const caf = globalThis.cancelAnimationFrame;
    if (typeof raf === "function") {
      const handle = raf(() => {
        inputRef.current?.focus?.();
      });
      return () => {
        if (typeof caf === "function") {
          caf(handle);
        }
      };
    }
    const timer = setTimeout(() => {
      inputRef.current?.focus?.();
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [visible, initialMode, initialQuery]);

  // Global `/` and `Mod+Shift+K` opener plus an `Escape` safety net for when focus sits
  // outside the dialog subtree (`WOS-37` replaced the old `Mod+K` chord). A bare `/` is ignored
  // when the keystroke originates inside a text-entry surface so typing is never hijacked.
  // Guarded for the offline `node --test` runtime, which provides no `window`.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isImeComposingEvent(event)) {
        return;
      }
      const key = typeof event.key === "string" ? event.key : "";
      if (isPaletteShortcut(event as PaletteShortcutEvent)) {
        event.preventDefault();
        if (visible) {
          closePalette();
        } else {
          setShortcutOpen(true);
        }
        return;
      }
      if (key === "Escape" && visible) {
        event.preventDefault();
        closePalette();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible, closePalette]);

  // `WOS-37`: debounce (`80ms`) a full-text `nodes.list` query while typing so SQLite FTS5 body
  // matches appear with their 1-line `snippet`. Failures are non-fatal: the local grouped
  // catalog results keep rendering, so the palette still works without the FTS index.
  useEffect(() => {
    if (!visible || showAsk || trimmedQuery.length === 0) {
      setPassageMatches([]);
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const result = await rpc.listNodes(
            {
              query: trimmedQuery,
              limit: CMDK_FTS_RESULT_LIMIT,
              ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
              scopeMode: scope.mode,
            },
            { signal: controller.signal },
          );
          if (cancelled || controller.signal.aborted) {
            return;
          }
          setPassageMatches(result.items);
        } catch {
          if (!cancelled && !controller.signal.aborted) {
            setPassageMatches([]);
          }
        }
      })();
    }, CMDK_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [visible, showAsk, trimmedQuery, rpc, scope.workspacePath, scope.mode]);

  useEffect(
    () => () => {
      requestRef.current?.abort();
    },
    [],
  );

  // `search.askCited` — debounced only by React batching; one in-flight request at a time.
  useEffect(() => {
    if (!visible || !showAsk) {
      return;
    }
    if (askQuery.length === 0) {
      setAskResult(null);
      setAskError(null);
      setAskLoading(false);
      return;
    }
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setAskLoading(true);
    setAskError(null);
    setHandoffStatus("idle");
    setManualPromptText(null);
    setPromptPreviewOpen(false);
    void (async () => {
      try {
        const result = await rpc.call(
          "search.askCited",
          {
            query: askQuery,
            ...(scope.workspacePath !== undefined ? { workspacePath: scope.workspacePath } : {}),
            scopeMode: scope.mode,
            limit: ASK_CITED_LIMIT,
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) {
          return;
        }
        setAskResult(result);
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        if (error instanceof WikiWizRpcClientError) {
          setAskError({ code: error.code, message: error.message });
        } else {
          setAskError({
            code: "INTERNAL_ERROR",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setAskLoading(false);
        }
      }
    })();
  }, [visible, showAsk, askQuery, askNonce, rpc, scope.workspacePath, scope.mode]);

  const runAction = useCallback(
    (action: () => void | Promise<void>) => {
      const outcome = action();
      if (outcome !== undefined && typeof (outcome as Promise<void>).then === "function") {
        void Promise.resolve(outcome).catch(() => undefined);
      }
      closePalette();
    },
    [closePalette],
  );

  const quickActionRows = useMemo<readonly PaletteRow[]>(() => {
    const scratchSeed: WikiWizDraftSeed = {
      scopes: [],
      suggestedType: "note",
    };
    return [
      {
        kind: "action",
        id: "action:new-scratch-note",
        title: tr("actionNewScratchNote"),
        hint: tr("actionNewScratchNoteHint"),
        run: () => runAction(() => onCreateScratchNote?.(scratchSeed)),
      },
      {
        kind: "action",
        id: "action:switch-system-flow",
        title: tr("actionSwitchToSystemFlow"),
        hint: tr("actionSwitchToSystemFlowHint"),
        run: () => runAction(() => onSwitchCanvasMode?.("flow")),
      },
      {
        kind: "action",
        id: "action:run-harvester-now",
        title: tr("actionRunHarvesterNow"),
        hint: tr("actionRunHarvesterNowHint"),
        run: () => runAction(() => onRunHarvesterNow?.()),
      },
    ];
  }, [
    onCreateScratchNote,
    onRunHarvesterNow,
    onSwitchCanvasMode,
    runAction,
    tr,
  ]);

  const sections = useMemo<readonly PaletteSection[]>(() => {
    const items = catalogItems ?? [];
    const searchTerm = isAskIntent ? askQuery : trimmedQuery;
    const tokens = normalizeQuery(searchTerm).split(/\s+/).filter((token) => token.length > 0);

    const actionRows =
      tokens.length === 0
        ? quickActionRows
        : quickActionRows.filter((row) =>
            matchesTokens(`${row.title} ${row.hint ?? ""}`, tokens),
          );

    const next: PaletteSection[] = [
      {
        id: "actions",
        label: tr("groupActions"),
        rows: actionRows,
      },
    ];

    // `D009` / `WOS-60`: an empty query is a quiet action launcher, never a document preview
    // list. Only the 3 non-document quick actions render until the reader types a query.
    if (tokens.length === 0 || (items.length === 0 && passageMatches.length === 0)) {
      return next;
    }

    const normalizedTerm = normalizeQuery(searchTerm);
    const localTitleMatches: Array<{ item: NodeCatalogItem; score: number }> = [];
    const connectedTitleMatches: Array<{ item: NodeCatalogItem; score: number }> = [];
    for (const item of items) {
      const score = documentScore(item, normalizedTerm, tokens);
      if (score === null) {
        continue;
      }
      if (isConnectedHit(item)) {
        connectedTitleMatches.push({ item, score });
      } else {
        localTitleMatches.push({ item, score });
      }
    }

    const localPassages = passageMatches.filter((item) => !isConnectedHit(item));
    const connectedHits = mergeConnectedSearchHits(connectedTitleMatches, passageMatches);

    // `D021` §3: when connected 1-hop project hits appear alongside search results, render
    // badge-free local hits first under `In <Project>` followed by `From connected projects`.
    if (connectedHits.length > 0) {
      localTitleMatches.sort((left, right) => {
        if (right.score !== left.score) {
          return right.score - left.score;
        }
        const byTitle = left.item.title.localeCompare(right.item.title);
        return byTitle !== 0 ? byTitle : left.item.id.localeCompare(right.item.id);
      });

      const shownLocalIds = new Set<string>();
      const localRows: PaletteRow[] = [];
      for (const { item } of localTitleMatches) {
        if (shownLocalIds.has(item.id)) {
          continue;
        }
        shownLocalIds.add(item.id);
        localRows.push({
          kind: "document",
          id: `doc:${item.id}`,
          title: formatPaletteDocTitle(item.title),
          meta: formatNodeTypeLabel(item.type),
          isConnected: false,
          run: () => openSearchOrConnectedHit(item.id, false),
        });
      }
      for (const item of dedupePassageMatches(localPassages, shownLocalIds)) {
        const snippet = normalizeFtsSnippet(item.snippet);
        localRows.push({
          kind: "document",
          id: `passage:${item.id}`,
          title: formatPaletteDocTitle(item.title),
          ...(snippet.length > 0 ? { snippet } : {}),
          ...(snippet.length > 0
            ? { variant: "passage" as const, heightPx: CMDK_PASSAGE_ROW_HEIGHT_PX }
            : {}),
          meta: formatNodeTypeLabel(item.type),
          isConnected: false,
          run: () => openSearchOrConnectedHit(item.id, false),
        });
      }

      if (localRows.length > 0) {
        const projectName = scope.workspaceSummary?.name?.trim();
        const localSectionLabel =
          projectName && projectName.length > 0
            ? tr("groupInProject", { project: projectName })
            : tr("groupLocalProjectFallback");
        next.push({
          id: "local",
          label: localSectionLabel,
          rows: localRows,
        });
      }

      const connectedRows: PaletteRow[] = connectedHits.map((item) => {
        const snippet = normalizeFtsSnippet(item.snippet);
        const ownerLabel = resolveConnectedWorkspaceLabel(item, tr("connectedProjectFallback"));
        const ownerScopeKey = item.owningWorkspacePath ?? item.owningWorkspaceId ?? "peer";
        return {
          kind: "document",
          id: `connected:${ownerScopeKey}:${item.id}`,
          title: formatPaletteDocTitle(item.title),
          ...(snippet.length > 0 ? { snippet } : {}),
          ...(snippet.length > 0
            ? { variant: "passage" as const, heightPx: CMDK_PASSAGE_ROW_HEIGHT_PX }
            : {}),
          meta: formatNodeTypeLabel(item.type),
          originBadge: `${ownerLabel} ↗`,
          isConnected: true,
          ...(item.owningWorkspacePath !== undefined
            ? { owningWorkspacePath: item.owningWorkspacePath }
            : {}),
          run: () => openSearchOrConnectedHit(item.id, true, item.owningWorkspacePath),
        };
      });

      next.push({
        id: "connected",
        label: tr("groupConnectedProjects"),
        rows: connectedRows,
      });

      return next;
    }

    const docLimit = DOCS_PER_GROUP_LIMIT;

    const byGroup = new Map<DocGroupId, Array<{ item: NodeCatalogItem; score: number }>>();
    for (const entry of localTitleMatches) {
      const chapter = spineChapterForNode(entry.item);
      const group: DocGroupId = chapter === "working-notes" ? "live-systems" : chapter;
      if (!DOC_GROUP_ORDER.includes(group)) {
        continue;
      }
      const bucket = byGroup.get(group) ?? [];
      bucket.push(entry);
      byGroup.set(group, bucket);
    }

    const shownNodeIds = new Set<string>();

    for (const group of DOC_GROUP_ORDER) {
      const bucket = byGroup.get(group) ?? [];
      if (bucket.length === 0) {
        continue;
      }
      bucket.sort((left, right) => {
        if (right.score !== left.score) {
          return right.score - left.score;
        }
        const byTitle = left.item.title.localeCompare(right.item.title);
        return byTitle !== 0 ? byTitle : left.item.id.localeCompare(right.item.id);
      });
      const visibleBucket = bucket.slice(0, docLimit);
      for (const entry of visibleBucket) {
        shownNodeIds.add(entry.item.id);
      }
      next.push({
        id: group,
        label: groupLabel(group, tr),
        rows: visibleBucket.map(({ item }) => ({
          kind: "document" as const,
          id: `doc:${item.id}`,
          title: formatPaletteDocTitle(item.title),
          meta: formatNodeTypeLabel(item.type),
          isConnected: false,
          run: () => openSearchOrConnectedHit(item.id, false),
        })),
      });
    }

    // `WOS-37`: full-text FTS5 body matches that the title-only groups did not already show,
    // ordered by `lexicalScore` and rendered with their 1-line `snippet` under the title.
    if (tokens.length > 0 && localPassages.length > 0) {
      const passages = dedupePassageMatches(localPassages, shownNodeIds);
      if (passages.length > 0) {
        next.push({
          id: "passages",
          label: tr("groupPassages"),
          rows: passages.map((item) => {
            const snippet = normalizeFtsSnippet(item.snippet);
            return {
              kind: "document" as const,
              id: `passage:${item.id}`,
              title: formatPaletteDocTitle(item.title),
              ...(snippet.length > 0 ? { snippet } : {}),
              ...(snippet.length > 0
                ? { variant: "passage" as const, heightPx: CMDK_PASSAGE_ROW_HEIGHT_PX }
                : {}),
              meta: formatNodeTypeLabel(item.type),
              isConnected: false,
              run: () => openSearchOrConnectedHit(item.id, false),
            };
          }),
        });
      }
    }

    return next;
  }, [
    askQuery,
    catalogItems,
    isAskIntent,
    openSearchOrConnectedHit,
    passageMatches,
    quickActionRows,
    scope.workspaceSummary?.name,
    tr,
    trimmedQuery,
  ]);

  const { entries: layoutEntries, rows: flatRows } = useMemo(
    () => buildLayout(sections),
    [sections],
  );

  const safeActiveIndex =
    flatRows.length === 0 ? 0 : Math.min(activeIndex, flatRows.length - 1);
  const activeRow = flatRows.length === 0 ? null : flatRows[safeActiveIndex] ?? null;
  const glideEntry = layoutEntries.find(
    (entry) => entry.kind === "row" && entry.rowIndex === safeActiveIndex,
  );

  const moveSelection = useCallback(
    (delta: number) => {
      if (flatRows.length === 0) {
        return;
      }
      setActiveIndex((current) => {
        const next = (current + delta + flatRows.length) % flatRows.length;
        return next;
      });
    },
    [flatRows.length],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (isImeComposingEvent(event)) {
        return;
      }
      const key = typeof event?.key === "string" ? event.key : "";
      if (key === "Escape") {
        event.preventDefault();
        closePalette();
        return;
      }
      if (key === "Tab") {
        event.preventDefault();
        if (!event.shiftKey && mode === "search") {
          setMode("ask");
          setHighlightedCitation(null);
          return;
        }
        if (event.shiftKey && mode === "ask") {
          setMode("search");
        }
        return;
      }
      if (mode === "ask") {
        if (key === "Enter") {
          event.preventDefault();
          setAskNonce((current) => current + 1);
        }
        return;
      }
      if (key === "ArrowDown") {
        event.preventDefault();
        moveSelection(1);
        return;
      }
      if (key === "ArrowUp") {
        event.preventDefault();
        moveSelection(-1);
        return;
      }
      if (key === "Enter") {
        event.preventDefault();
        if (isAskIntent && askQuery.length > 0) {
          setMode("ask");
          setHighlightedCitation(null);
          return;
        }
        if (activeRow !== null) {
          activeRow.run();
        }
      }
    },
    [activeRow, askQuery, closePalette, isAskIntent, mode, moveSelection],
  );

  if (!visible) {
    return null;
  }

  const totalMatches = sections.reduce((count, section) => {
    if (section.id === "actions") {
      return count;
    }
    return count + section.rows.length;
  }, 0);

  const renderCitation = (
    sentence: CitedAnswerSentence,
    source: CitedSourceSpan,
  ): JSX.Element => {
    const highlighted = highlightedCitation === source.citationNumber;
    return createElement(
      "button",
      {
        key: `${sentence.sentenceIndex}:${source.citationNumber}`,
        type: "button",
        className: "ww-cmdk-citation",
        "data-cmdk-citation": source.citationNumber,
        "data-cmdk-citation-sentence": sentence.sentenceIndex,
        "data-highlighted": String(highlighted),
        "aria-label": tr("askCitationLabel", { number: source.citationNumber }),
        onMouseEnter: () => setHighlightedCitation(source.citationNumber),
        onMouseLeave: () => setHighlightedCitation(null),
        onFocus: () => {
          setHighlightedCitation(source.citationNumber);
          globalThis.document
            ?.querySelector?.(`[data-cmdk-source-number="${String(source.citationNumber)}"]`)
            ?.scrollIntoView?.({ block: "nearest" });
        },
        onBlur: () => setHighlightedCitation(null),
        onClick: () => {
          setHighlightedCitation(source.citationNumber);
          globalThis.document
            ?.querySelector?.(`[data-cmdk-source-number="${String(source.citationNumber)}"]`)
            ?.scrollIntoView?.({ block: "nearest" });
        },
      },
      `[${source.citationNumber}]`,
    );
  };

  const renderSourceCards = (result: SearchAskCitedResult): JSX.Element =>
    createElement(
      "div",
      { className: "ww-cmdk-sources", "data-cmdk-sources": "true" },
      createElement(
        "span",
        { className: "ww-cmdk-sources-label" },
        tr("askSourcesLabel"),
      ),
      result.sources.map((source) => {
        const highlighted = highlightedCitation === source.citationNumber;
        const isConnected = isConnectedHit(source);
        const ownerLabel = isConnected
          ? resolveConnectedWorkspaceLabel(source, tr("connectedProjectFallback"))
          : null;
        return createElement(
          "button",
          {
            key: `${source.owningWorkspacePath ?? source.owningWorkspaceId ?? "local"}:${source.nodeId}:${source.citationNumber}`,
            type: "button",
            className: "ww-cmdk-source",
            "data-cmdk-source": source.nodeId,
            "data-cmdk-source-number": source.citationNumber,
            "data-cmdk-local": isConnected ? "false" : "true",
            ...(isConnected && source.owningWorkspacePath
              ? { "data-cmdk-owning-workspace": source.owningWorkspacePath }
              : {}),
            "data-highlighted": String(highlighted),
            "aria-label": tr("askSourceOpen", { title: source.title }),
            onMouseEnter: () => setHighlightedCitation(source.citationNumber),
            onMouseLeave: () => setHighlightedCitation(null),
            onFocus: () => setHighlightedCitation(source.citationNumber),
            onBlur: () => setHighlightedCitation(null),
            onClick: () =>
              openSearchOrConnectedHit(
                source.nodeId,
                isConnected,
                source.owningWorkspacePath,
              ),
          },
          createElement(
            "span",
            { className: "ww-cmdk-source-number" },
            `[${source.citationNumber}]`,
          ),
          createElement(
            "span",
            { className: "ww-cmdk-source-body" },
            createElement(
              "span",
              { className: "ww-cmdk-source-title" },
              formatPaletteDocTitle(source.title),
            ),
            createElement(
              "span",
              { className: "ww-cmdk-source-excerpt" },
              cleanCmdkProse(source.excerpt),
            ),
            createElement(
              "span",
              { className: "ww-cmdk-source-meta" },
              createElement("span", null, sourceMetaLabel(source)),
              ownerLabel !== null
                ? createElement(
                    "span",
                    {
                      className: "ww-cmdk-source-origin",
                      "data-cmdk-origin-badge": "true",
                    },
                    `${ownerLabel} ↗`,
                  )
                : null,
            ),
          ),
        );
      }),
    );

  const renderHandoffControls = (
    handoffPayload: AiChatHandoffPayload,
    manualMode: boolean,
  ): JSX.Element => {
    const promptForCopy = manualPromptText ?? handoffPayload.prompt;
    if (manualMode) {
      return createElement(
        "div",
        { className: "ww-cmdk-handoff-actions", "data-cmdk-manual-handoff": "true" },
        createElement(
          "button",
          {
            type: "button",
            className: "ww-cmdk-handoff-btn",
            "data-cmdk-copy-prompt": "true",
            "data-cmdk-ask-handoff": "true",
            onClick: () => {
              void copyExplicitPrompt(promptForCopy);
            },
          },
          handoffStatus === "copied" ? tr("askHandoffCopied") : tr("askCopyPromptButton"),
        ),
        createElement(
          "button",
          {
            type: "button",
            className: "ww-cmdk-handoff-btn ww-cmdk-handoff-btn-secondary",
            "data-cmdk-view-prompt": "true",
            "aria-expanded": promptPreviewOpen ? "true" : "false",
            onClick: () => setPromptPreviewOpen((prev) => !prev),
          },
          promptPreviewOpen ? tr("askHidePromptButton") : tr("askViewPromptButton"),
        ),
      );
    }

    return createElement(
      "div",
      { className: "ww-cmdk-handoff-actions" },
      createElement(
        "button",
        {
          type: "button",
          className: "ww-cmdk-handoff-btn",
          "data-cmdk-ask-handoff": "true",
          disabled: handoffStatus === "sending" || handoffStatus === "sent",
          onClick: () => {
            void triggerHandoff(handoffPayload);
          },
        },
        handoffStatus === "sending"
          ? tr("askHandoffSending")
          : handoffStatus === "sent"
            ? tr("askHandoffSent")
            : (handoffPayload.label ?? tr("askInChatButton")),
      ),
    );
  };

  const renderPrunerNotice = (result: SearchAskCitedResult): JSX.Element | null =>
    result.prunerBudget.exceedsThreshold
      ? createElement(
          "p",
          { className: "ww-cmdk-empty", "data-cmdk-ask-truncated": "true" },
          tr("askTruncated"),
        )
      : null;

  /**
   * `WOS-37` & `D023`: renders the cited-answer receipt honestly across all Plane B modes.
   * `"passages-only"` with `plane: "coding-agent-handoff"` (or `handoff`) shows 0ms ranked
   * cited passages plus the calm `Ask in chat →` handoff button; `"rules-only"` shows calm
   * passages with zero error banners; legacy `"passages-only"` preserves the offline label.
   */
  const renderAnswer = (result: SearchAskCitedResult): JSX.Element => {
    const synthesisMode = resolveSynthesisMode(result);
    if (isPassagesOnly(result)) {
      const handoffPayload = resolveAskChatHandoff(
        askQuery,
        result,
        scope.workspacePath,
      );
      const isRulesOnly = result.plane === "rules-only" && handoffPayload === null;
      const isManualPromptMode =
        handoffPayload !== null &&
        (codingAgentHandoffMode === "clipboard-prompt" ||
          handoffStatus === "manual-prompt" ||
          handoffStatus === "copied" ||
          manualPromptText !== null);
      const effectiveProject =
        typeof projectName === "string" && projectName.trim().length > 0
          ? projectName.trim()
          : (scope.workspaceSummary?.name ?? tr("askProjectFallback"));
      const citedCount = result.sources.length;
      const headingText = handoffPayload
        ? tr("askHandoffHeading")
        : isRulesOnly
          ? tr("askRulesOnlyHeading")
          : tr("askPassagesOnlyHeading");
      const bodyText = isManualPromptMode
        ? citedCount > 1
          ? tr("askCopyHintWithDocs", { count: citedCount, project: effectiveProject })
          : citedCount === 1
            ? tr("askCopyHintOneDoc", { project: effectiveProject })
            : tr("askCopyHintPlain", { project: effectiveProject })
        : handoffPayload
          ? tr("askHandoffBody")
          : isRulesOnly
            ? tr("askRulesOnlyBody")
            : tr("askPassagesOnlyBody");
      const promptForPreview = manualPromptText ?? handoffPayload?.prompt ?? "";
      return createElement(
        "div",
        {
          className: "ww-cmdk-answer",
          "data-cmdk-answer": "true",
          "data-cmdk-synthesis-mode": synthesisMode,
          ...(result.plane !== undefined ? { "data-cmdk-plane": result.plane } : {}),
        },
        createElement(
          "div",
          { className: "ww-cmdk-passages-header" },
          createElement(
            "p",
            { className: "ww-cmdk-passages-heading", "data-cmdk-passages-heading": "true" },
            headingText,
          ),
          handoffPayload !== null ? renderHandoffControls(handoffPayload, isManualPromptMode) : null,
        ),
        createElement(
          "p",
          { className: "ww-cmdk-passages-note", "data-cmdk-passages-note": "true" },
          bodyText,
        ),
        isManualPromptMode && promptPreviewOpen && promptForPreview.length > 0
          ? createElement(
              "pre",
              {
                ref: promptPreRef,
                className: "ww-cmdk-handoff-pre",
                "data-cmdk-handoff-prompt": "true",
              },
              promptForPreview,
            )
          : null,
        renderPrunerNotice(result),
        renderSourceCards(result),
      );
    }
    return createElement(
      "div",
      {
        className: "ww-cmdk-answer",
        "data-cmdk-answer": "true",
        "data-cmdk-synthesis-mode": synthesisMode,
      },
      createElement(
        "p",
        { className: "ww-cmdk-answer-prose", dir: "auto" },
        result.sentences.map((sentence) => {
          const highlighted =
            highlightedCitation !== null &&
            sentence.citationNumbers.includes(highlightedCitation);
          return createElement(
            "span",
            {
              key: sentence.sentenceIndex,
              className: "ww-cmdk-sentence",
              "data-cmdk-sentence": sentence.sentenceIndex,
              "data-highlighted": String(highlighted),
            },
            createElement("span", null, `${cleanCmdkProse(sentence.text)} `),
            sentence.citations.map((source) => renderCitation(sentence, source)),
          );
        }),
      ),
      createElement(
        "p",
        { className: "ww-cmdk-answer-heading" },
        tr("askHighlightHint"),
      ),
      renderPrunerNotice(result),
      renderSourceCards(result),
    );
  };

  return (
    <>
      {createElement(
        "style",
        { "data-wikiweb-view-css": CMDK_STYLE_TAG_ATTRIBUTE },
        CMDK_VIEW_CSS,
      )}
      <div
        className="ww-cmdk-backdrop"
        data-cmdk-backdrop="true"
        onClick={closePalette}
        aria-hidden="true"
      />
      <div
        className="ww-cmdk-dialog"
        data-wikiweb-view="cmdk"
        data-cmdk-dialog="true"
        data-cmdk-mode={mode}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dialogLabel")}
        onKeyDown={handleKeyDown}
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <div className="ww-cmdk-search-row">
          <button
            type="button"
            className="ww-cmdk-mode-chip"
            data-mode={mode}
            data-cmdk-mode-chip={mode}
            aria-pressed={mode === "ask"}
            aria-label={
              mode === "ask"
                ? `${tr("modeAsk")} · ${tr("shiftTabToSearch")}`
                : `${tr("modeSearch")} · ${tr("tabToAsk")}`
            }
            onClick={() => {
              setMode((current) => {
                const next = current === "search" ? "ask" : "search";
                if (next === "ask") {
                  setHighlightedCitation(null);
                }
                return next;
              });
              inputRef.current?.focus?.();
            }}
          >
            {mode === "ask" ? tr("modeAsk") : tr("modeSearch")}
          </button>
          <input
            ref={(el) => {
              inputRef.current = el;
            }}
            className="ww-cmdk-input"
            type="text"
            dir="auto"
            data-cmdk-input="true"
            role="combobox"
            aria-expanded="true"
            aria-controls="ww-cmdk-listbox"
            aria-autocomplete="list"
            {...(activeRow !== null
              ? { "aria-activedescendant": `ww-cmdk-row-${safeActiveIndex}` }
              : {})}
            aria-label={tr("inputLabel")}
            placeholder={mode === "ask" ? tr("placeholderAsk") : tr("placeholder")}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setActiveIndex(0);
            }}
          />
          {mode === "search" && isAskIntent && askQuery.length > 0 ? (
            <span className="ww-cmdk-ask-intent" data-cmdk-ask-intent="true">
              {tr("askIntentHint")}
            </span>
          ) : null}
          {mode === "search" && trimmedQuery.length > 0 ? (
            <button
              type="button"
              className="ww-cmdk-mode-chip"
              data-cmdk-tab-hint="true"
              aria-label={tr("tabToAsk")}
              onClick={() => {
                setMode("ask");
                setHighlightedCitation(null);
                inputRef.current?.focus?.();
              }}
            >
              {tr("tabToAsk")}
            </button>
          ) : null}
        </div>

        <div className="ww-cmdk-body">
          {mode === "ask" ? (
            <div data-cmdk-ask-view="true">
              <div className="ww-cmdk-ask-toolbar" data-cmdk-ask-toolbar="true">
                <span className="ww-cmdk-answer-heading" data-cmdk-ask-query={askQuery}>
                  {askQuery.length > 0 ? tr("askAnswerLabel") : tr("askIdleTitle")}
                </span>
                <span className="ww-cmdk-footer-spacer" />
                <button
                  type="button"
                  className="ww-cmdk-mode-chip"
                  data-cmdk-back-to-search="true"
                  onClick={() => {
                    setMode("search");
                    inputRef.current?.focus?.();
                  }}
                >
                  {tr("shiftTabToSearch")}
                </button>
              </div>
              {askLoading ? (
                <div className="ww-cmdk-notice" role="status" data-cmdk-ask-loading="true">
                  {tr("askLoading")}
                </div>
              ) : null}
              {askError !== null ? (
                <div
                  className="ww-cmdk-notice"
                  data-tone="error"
                  role="alert"
                  data-cmdk-ask-error="true"
                  data-error-code={askError.code}
                >
                  <strong>{tr("askErrorTitle")}</strong>
                  <span>
                    {askError.code === "UNIMPLEMENTED"
                      ? tr("askUnimplemented")
                      : askError.message.length > 0
                        ? askError.message
                        : tr("askErrorBody")}
                  </span>
                </div>
              ) : null}
              {askError === null && askResult !== null && askResult.empty ? (
                <div className="ww-cmdk-notice" data-tone="warn" data-cmdk-ask-empty="true">
                  <strong>{tr("askEmptyTitle")}</strong>
                  <span>{tr("askEmptyBody")}</span>
                  {(() => {
                    const emptyHandoff = resolveAskChatHandoff(
                      askQuery,
                      askResult,
                      scope.workspacePath,
                    );
                    const emptyManualMode =
                      codingAgentHandoffMode === "clipboard-prompt" ||
                      handoffStatus === "manual-prompt" ||
                      handoffStatus === "copied" ||
                      manualPromptText !== null;
                    return emptyHandoff !== null
                      ? renderHandoffControls(emptyHandoff, emptyManualMode)
                      : null;
                  })()}
                </div>
              ) : null}
              {askError === null && askResult !== null && !askResult.empty
                ? renderAnswer(askResult)
                : null}
              {askError === null && askResult === null && !askLoading ? (
                <div className="ww-cmdk-notice" data-cmdk-ask-idle="true">
                  <strong>{tr("askIdleTitle")}</strong>
                  <span>{tr("askIdleBody")}</span>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="ww-cmdk-list" id="ww-cmdk-listbox" role="listbox" aria-label={tr("dialogLabel")}>
              {glideEntry !== undefined ? (
                <div
                  className="ww-cmdk-glide"
                  data-cmdk-highlight="true"
                  data-cmdk-highlight-index={safeActiveIndex}
                  data-cmdk-highlight-offset={glideEntry.top}
                  style={{
                    transform: `translateY(${glideEntry.top}px)`,
                    height: `${activeRow?.heightPx ?? CMDK_ROW_HEIGHT_PX}px`,
                  }}
                />
              ) : null}
              {layoutEntries.map((entry) => {
                if (entry.kind === "heading") {
                  return (
                    <div
                      key={`heading:${entry.sectionId}`}
                      className="ww-cmdk-group-heading"
                      data-cmdk-group={entry.sectionId}
                      role="presentation"
                    >
                      {entry.label}
                    </div>
                  );
                }
                const row = flatRows[entry.rowIndex ?? 0]!;
                const active = entry.rowIndex === safeActiveIndex;
                return (
                  <button
                    key={row.id}
                    ref={
                      active
                        ? (el) => {
                            if (el && typeof el.scrollIntoView === "function") {
                              el.scrollIntoView({ block: "nearest" });
                            }
                          }
                        : undefined
                    }
                    type="button"
                    role="option"
                    id={`ww-cmdk-row-${entry.rowIndex}`}
                    aria-selected={active}
                    tabIndex={-1}
                    className="ww-cmdk-row"
                    data-active={String(active)}
                    data-cmdk-row={entry.rowIndex}
                    data-cmdk-row-kind={row.kind}
                    data-cmdk-row-id={row.id}
                    data-cmdk-group-row={entry.sectionId}
                    {...(row.isConnected !== undefined
                      ? { "data-cmdk-local": row.isConnected ? "false" : "true" }
                      : {})}
                    {...(row.owningWorkspacePath !== undefined
                      ? { "data-cmdk-owning-workspace": row.owningWorkspacePath }
                      : {})}
                    {...(row.variant !== undefined
                      ? { "data-cmdk-row-variant": row.variant }
                      : {})}
                    onMouseEnter={() => setActiveIndex(entry.rowIndex ?? 0)}
                    onClick={row.run}
                  >
                    {row.snippet !== undefined ? (
                      <span className="ww-cmdk-row-body">
                        <span className="ww-cmdk-row-title" dir="auto">
                          {row.title}
                        </span>
                        <span
                          className="ww-cmdk-row-snippet"
                          dir="auto"
                          data-cmdk-row-snippet="true"
                          title={row.snippet}
                        >
                          {renderHighlightedSnippet(row.snippet, trimmedQuery)}
                        </span>
                      </span>
                    ) : (
                      <span className="ww-cmdk-row-title" dir="auto">
                        {row.title}
                      </span>
                    )}
                    {row.hint !== undefined ? (
                      <span className="ww-cmdk-row-hint">{row.hint}</span>
                    ) : null}
                    {row.originBadge !== undefined ? (
                      <span className="ww-cmdk-row-origin" data-cmdk-origin-badge="true">
                        {row.originBadge}
                      </span>
                    ) : null}
                    {row.meta !== undefined ? (
                      <span className="ww-cmdk-row-meta">{row.meta}</span>
                    ) : null}
                  </button>
                );
              })}
              {flatRows.length === 0 ? (
                <p className="ww-cmdk-empty" data-cmdk-empty="true">
                  {trimmedQuery.length === 0
                    ? tr("emptyQueryHint", {
                        count: (catalogItems ?? []).length,
                      })
                    : tr("noMatches", { query: trimmedQuery })}
                </p>
              ) : null}
            </div>
          )}
        </div>

        <div className="ww-cmdk-footer" data-cmdk-footer="true">
          {mode === "search" ? (
            <>
              <span>{tr("footerMove")}</span>
              <span>{tr("footerOpen")}</span>
              <span>{tr("footerAsk")}</span>
              <span className="ww-cmdk-footer-spacer" />
              {trimmedQuery.length > 0 ? (
                <span data-cmdk-match-count={totalMatches}>
                  {totalMatches === 1
                    ? tr("matchCountSingle")
                    : tr("matchCount", { count: totalMatches })}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <span>{tr("footerClose")}</span>
              <span className="ww-cmdk-footer-spacer" />
              <span>{tr("shiftTabToSearch")}</span>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export default CmdkPalette;
