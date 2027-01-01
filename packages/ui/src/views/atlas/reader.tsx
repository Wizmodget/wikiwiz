/**
 * Sprint 2 Tactile Reading Room & Read-Along TOC Spine (`src/client/views/atlas/reader.tsx` — `WOS-27`).
 *
 * Implements `wiki/specs/spec-human-ui-and-reading-ergonomics.md` & `D005`:
 * 1. Quiet 2-stop `Full article | Key points` switch above the headline (`Source` & `Edit` tucked
 *    into subtle secondary actions; zero uppercase eyebrow kickers).
 * 2. Paragraph-anchored `Key points` with `Jump ↵` switching to `Full article`, scrolling smoothly
 *    to the backing `##` section/paragraph, and pulsing a 1.5s `--dsw-alias-brand-primary` highlight.
 * 3. Slim (`200px`, bounded `190px–210px`) sticky Read-Along TOC spine: `On this page`, tabular-numeral
 *    `X min left`, vertical progress track + active-heading dot synced via scroll / `IntersectionObserver`,
 *    and a compact expandable `Connections (N)` card below.
 * 4. Hover (short intent delay) or click `[[wikilink]]` Margin Peek card displaying human title,
 *    1-sentence thesis, status, and `Open full →` while preserving scroll position on close.
 * 5. Floating dark Text-Selection Action Pill (`✦ Rewrite simpler` · `Edit in place` · `Copy quote`)
 *    positioned cleanly above selections without overlapping heading text, preserving `D003` governance.
 * 6. Inline Proposal Mount Slot (`renderInlineProposals?: (node: WikiNode) => ReactNode`) for `WOS-28`/`WOS-31`.
 */

import {
  Fragment,
  isValidElement,
  type JSX,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { WikiWizTranslateFn } from "../../contracts.js";
import { stripCaptureProvenanceFooter } from "@wikiwiz/runtime/proposal-brief";
import type {
  AtlasSaveNodeResult,
  NodeGetParams,
  NodeGetResult,
} from "../../contracts.js";
import {
  type NodeTitleIndex,
  type WikiWebActiveScope,
  type WikiWizRpcClient,
  WikiWizRpcClientError,
} from "../../contracts.js";
import type {
  DeliveryState,
  EpistemicStatus,
  NodeOriginKind,
  WikiNode,
} from "@wikiwiz/core/contracts/ontology.js";
import { getGovernanceZone } from "@wikiwiz/core/contracts/ontology.js";
import {
  boundaryText,
  CertificationBadge,
  cleanDisplayTitle,
  DeliveryBadge,
  describeCertification,
  describeOriginReadOnlyNotice,
  DocumentOriginPill,
  estimateReadingMinutesLeft,
  extractAnchoredKeyPoints,
  extractHumanThesis,
  extractTocHeadings,
  formatExternalWorkRef,
  formatNodeTypeLabel,
  GuardrailBanner,
  humanizeLinkVerb,
  InvariantsSpecTable,
  resolveNodeTitle,
  SupersessionBanner,
} from "../../design-system/index.js";
import { copyTextToClipboard, type HostCopyTextFn } from "../../design-system/clipboard.js";
import {
  ATLAS_PRIMARY_READER_MODES,
  type AtlasEdgeGroup,
  type AtlasPrimaryReaderMode,
  type AtlasReaderMode,
  buildScopeParams,
  computeScrollProgress,
  computeSelectionPillPosition,
  extraInboundWikilinkSources,
  extractSupersededByIds,
  groupEdgesByVerb,
  pickActiveTocHeading,
  replaceSelectedPassageInMarkdown,
  resolveAtlasTiers,
  resolveCatalogItemPeekSummary,
  resolvePeekSummaryFromNodeResult,
  rewritePassageSimpler,
  type SelectionBoxRect,
  stripInlineMarkdown,
} from "./helpers.js";
import { AtlasMarkdownProse, renderHeadlineInline } from "./markdown.js";
import { atlasText, describeAtlasRpcError } from "./text.js";

const SECTION_HIGHLIGHT_DURATION_MS = 1500;
const PEEK_HOVER_INTENT_MS = 180;
const PEEK_HOVER_CLOSE_MS = 220;

export type AtlasReaderState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly nodeId: string }
  | {
      readonly status: "error";
      readonly nodeId: string;
      readonly message: string;
      readonly isNotFound?: boolean;
    }
  | { readonly status: "ready"; readonly nodeId: string; readonly result: NodeGetResult };

export interface EditNodeRequestOptions {
  readonly focusPassage?: string;
  readonly initialRawMarkdown?: string;
  readonly initialRationale?: string;
}

export interface AtlasReaderPaneProps {
  readonly t?: WikiWizTranslateFn;
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly selectedNodeId: string | null;
  readonly refreshNonce?: number;
  readonly catalogIndex?: NodeTitleIndex;
  readonly hidden?: boolean;
  /** Whether a direct fast Plane B model is active for inline `Simplify` (`D023` §1). Defaults to `true`. */
  readonly planeBAvailable?: boolean;
  /** Optional explicit override for inline `Simplify` visibility (`D023` §1). Defaults to `true`. */
  readonly simplifyAvailable?: boolean;
  /** Sprint 2/3 slot mounting `InlineDocumentProposals` (`WOS-28` / `WOS-39`) at top (`null`) or `##` section (`sectionAnchorId`). */
  readonly renderInlineProposals?: (node: WikiNode, sectionAnchorId?: string | null) => ReactNode;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onEditNode?: (node: WikiNode, options?: EditNodeRequestOptions) => void;
  readonly onNewNote?: () => void;
  readonly onSavedRewrite?: (savedNodeId: string) => void;
  readonly onJumpToWorkspace?: (workspacePath: string, nodeId?: string) => void;
  /** Optional host-native or host-RPC clipboard bridge (`WOS-212`). */
  readonly copyText?: HostCopyTextFn;
  /** Prefer `copyText` ahead of browser Clipboard APIs (e.g. VS Code Webviews). */
  readonly preferHostCopyFirst?: boolean;
}

interface MarginPeekState {
  readonly targetId: string;
  readonly pinned: boolean;
  readonly topPx: number;
}

interface ResolvedPeekFallbackEntry {
  readonly state: "loading" | "ready" | "missing";
  readonly summary: string | null;
  readonly title?: string;
  readonly status?: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly originKind?: NodeOriginKind;
  readonly originWorkspaceName?: string;
  readonly originWorkspacePath?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

interface ProseSelectionState {
  readonly text: string;
  readonly top: number;
  readonly left: number;
  readonly adjustedForHeading: boolean;
}

interface ConcisenessDraftState {
  readonly requestId: number;
  readonly originalText: string;
  readonly candidateText: string;
  readonly loading: boolean;
  readonly unavailableReason: string | null;
  readonly saving: boolean;
  readonly error: string | null;
  readonly receipt:
    | { readonly kind: "staged-proposal"; readonly proposalId: string }
    | { readonly kind: "saved-direct"; readonly nodeId: string }
    | null;
}

const PRIMARY_MODE_LABELS: Readonly<
  Record<AtlasPrimaryReaderMode, "modeFullArticle" | "modeKeyPoints">
> = {
  article: "modeFullArticle",
  keypoints: "modeKeyPoints",
};

function makeSyntheticDraftNode(
  nodeId: string,
  catalogIndex?: NodeTitleIndex,
): WikiNode {
  return {
    id: nodeId,
    title: resolveNodeTitle(nodeId, catalogIndex),
    type: "note",
    status: "exploratory",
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
      relativePath: `wiki/notes/${nodeId}.md`,
    },
  };
}

interface ConnectionGroupViewProps {
  readonly t: WikiWizTranslateFn | undefined;
  readonly direction: "outbound" | "inbound";
  readonly group: AtlasEdgeGroup;
  readonly catalogIndex?: NodeTitleIndex;
  readonly onSelectNode: (nodeId: string) => void;
}

function ConnectionGroupView({
  t,
  direction,
  group,
  catalogIndex,
  onSelectNode,
}: ConnectionGroupViewProps): JSX.Element {
  const allLinear =
    group.verb === "tracked-by" &&
    group.edges.length > 0 &&
    group.edges.every((edge) => /^linear:\/\//iu.test(edge.targetId));

  const verbHeading = allLinear
    ? atlasText(t, "inspectorTrackedInLinear")
    : humanizeLinkVerb(group.verb, direction);

  return (
    <div
      className="ww-atlas-conn-group"
      data-atlas-edge-group={`${direction}:${group.verb}`}
    >
      <span className="ww-atlas-conn-verb" data-atlas-verb={group.verb}>
        {verbHeading}
      </span>
      <div className="ww-atlas-conn-list">
        {group.edges.map((edge) => {
          const targetId = direction === "outbound" ? edge.targetId : edge.sourceId;
          if (edge.isExternalUri) {
            return (
              <span
                key={`${direction}-${group.verb}-${edge.ordinal}`}
                className="ww-atlas-conn-external"
                data-atlas-edge={`${direction}-external`}
                data-atlas-verb={group.verb}
              >
                {formatExternalWorkRef(targetId)}
              </span>
            );
          }

          const item = catalogIndex?.get(targetId);
          const humanTitle = stripInlineMarkdown(resolveNodeTitle(targetId, catalogIndex));
          const thesis = item ? extractHumanThesis(item.l0Signature, item.title) : "";
          const cert = item ? describeCertification(item.status).label : null;
          const hoverTooltip = [humanTitle, cert ? `(${cert})` : null, thesis ? `· ${thesis}` : null]
            .filter(Boolean)
            .join(" ");

          return (
            <button
              key={`${direction}-${group.verb}-${edge.ordinal}`}
              type="button"
              className="ww-atlas-conn-link"
              data-atlas-edge={direction}
              data-atlas-edge-target={targetId}
              data-atlas-verb={group.verb}
              title={hoverTooltip}
              onClick={() => onSelectNode(targetId)}
            >
              {humanTitle}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function findElementByAttributeValue(
  root: {
    readonly querySelectorAll?: (selector: string) => Iterable<Element> | ArrayLike<Element>;
    readonly querySelector?: (selector: string) => Element | null;
  } | null,
  attrName: string,
  expectedValue: string,
): Element | null {
  if (!root) {
    return null;
  }
  if (typeof root.querySelectorAll === "function") {
    const matches = Array.from(root.querySelectorAll(`[${attrName}]`));
    const exact = matches.find((el) => el.getAttribute(attrName) === expectedValue);
    if (exact) {
      return exact;
    }
  }
  if (typeof root.querySelector === "function") {
    try {
      return root.querySelector(`[${attrName}=${JSON.stringify(expectedValue)}]`);
    } catch {
      return null;
    }
  }
  return null;
}

function toBoxRect(rect: {
  readonly top: number;
  readonly bottom?: number;
  readonly left: number;
  readonly right?: number;
  readonly width?: number;
  readonly height?: number;
}): SelectionBoxRect {
  const right = rect.right ?? rect.left + (rect.width ?? 0);
  const bottom = rect.bottom ?? rect.top + (rect.height ?? 0);
  return {
    top: rect.top,
    bottom,
    left: rect.left,
    right,
  };
}

export function AtlasReaderPane({
  t,
  rpc,
  scope,
  selectedNodeId,
  refreshNonce = 0,
  catalogIndex,
  hidden = false,
  planeBAvailable,
  simplifyAvailable,
  renderInlineProposals,
  onSelectNode,
  onEditNode,
  onNewNote,
  onSavedRewrite,
  onJumpToWorkspace,
  copyText,
  preferHostCopyFirst,
}: AtlasReaderPaneProps): JSX.Element | null {
  const [readerMode, setReaderMode] = useState<AtlasReaderMode>("article");
  const [readerState, setReaderState] = useState<AtlasReaderState>(() =>
    selectedNodeId ? { status: "loading", nodeId: selectedNodeId } : { status: "idle" },
  );
  const [highlightedAnchorId, setHighlightedAnchorId] = useState<string | null>(null);
  const [pendingScrollAnchorId, setPendingScrollAnchorId] = useState<string | null>(null);
  const [scrollProgress, setScrollProgress] = useState<number>(0);
  const [activeHeadingAnchorId, setActiveHeadingAnchorId] = useState<string | null>(null);
  const [connectionsExpanded, setConnectionsExpanded] = useState<boolean>(false);
  const [peekState, setPeekState] = useState<MarginPeekState | null>(null);
  const [peekFallbacks, setPeekFallbacks] = useState<
    Readonly<Record<string, ResolvedPeekFallbackEntry>>
  >({});
  const [selectionState, setSelectionState] = useState<ProseSelectionState | null>(null);
  const [copiedQuote, setCopiedQuote] = useState<boolean>(false);
  const [concisenessDraft, setConcisenessDraft] = useState<ConcisenessDraftState | null>(null);
  const [simplifyRuntimeUnavailable, setSimplifyRuntimeUnavailable] = useState<boolean>(false);

  const articleRef = useRef<HTMLElement | null>(null);
  const proseHostRef = useRef<HTMLDivElement | null>(null);
  const lastHoveredChipTopRef = useRef<number>(8);
  const simplifyRequestSeqRef = useRef<number>(0);
  const peekRequestedRef = useRef<Set<string>>(new Set());
  const peekEpochRef = useRef<number>(0);
  const unmountedRef = useRef<boolean>(false);
  const hoverOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scopeMode = scope.mode;
  const workspacePath = scope.workspacePath;
  const showRewriteSimpler =
    (planeBAvailable ?? true) &&
    (simplifyAvailable ?? true) &&
    !simplifyRuntimeUnavailable;

  useEffect(() => {
    setSimplifyRuntimeUnavailable(false);
  }, [planeBAvailable, simplifyAvailable, workspacePath, refreshNonce]);

  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimerRef.current !== null) {
      clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers]);

  // Reset transient reading-room overlays when switching documents
  useEffect(() => {
    clearHoverTimers();
    setReaderMode("article");
    setHighlightedAnchorId(null);
    setPendingScrollAnchorId(null);
    setScrollProgress(0);
    setActiveHeadingAnchorId(null);
    setConnectionsExpanded(false);
    setPeekState(null);
    setSelectionState(null);
    setCopiedQuote(false);
    setConcisenessDraft(null);
    lastHoveredChipTopRef.current = 8;
    // Reset stage scroll so newly opened documents always display their `<h1>` cleanly
    // instead of inheriting a scrolled offset from the previous view or top inline proposal.
    const articleEl = articleRef.current;
    if (articleEl && typeof articleEl.closest === "function") {
      const scrollHost = articleEl.closest(".ww-viewport") as HTMLElement | null;
      if (scrollHost && typeof scrollHost.scrollTop === "number") {
        scrollHost.scrollTop = 0;
      }
    }
  }, [selectedNodeId, clearHoverTimers]);

  // Fetch canonical document
  useEffect(() => {
    if (!selectedNodeId) {
      setReaderState({ status: "idle" });
      return;
    }
    let cancelled = false;
    const nodeId = selectedNodeId;
    setReaderState((prev) =>
      prev.status === "ready" && prev.nodeId === nodeId
        ? prev
        : { status: "loading", nodeId },
    );
    void (async () => {
      try {
        const result = await rpc.getNode({
          nodeId,
          ...buildScopeParams({ mode: scopeMode, ...(workspacePath ? { workspacePath } : {}) }),
        });
        if (!cancelled) {
          setReaderState({ status: "ready", nodeId, result });
        }
      } catch (err) {
        if (!cancelled) {
          const isNotFound =
            err instanceof WikiWizRpcClientError && err.code === "NOT_FOUND";
          setReaderState({
            status: "error",
            nodeId,
            message: describeAtlasRpcError(err),
            isNotFound,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rpc, scopeMode, workspacePath, selectedNodeId, refreshNonce]);

  // Clear section-jump 1.5s highlight pulse cleanly after animation finishes
  useEffect(() => {
    if (!highlightedAnchorId) {
      return;
    }
    const timer = setTimeout(() => {
      setHighlightedAnchorId(null);
    }, SECTION_HIGHLIGHT_DURATION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [highlightedAnchorId]);

  // Execute smooth scroll once `Full article` DOM has rendered the target anchor
  useEffect(() => {
    if (!pendingScrollAnchorId || readerMode !== "article") {
      return;
    }
    const targetAnchor = pendingScrollAnchorId;
    setPendingScrollAnchorId(null);

    if (typeof document === "undefined") {
      return;
    }
    const container = articleRef.current;
    const targetEl =
      findElementByAttributeValue(container, "data-section-anchor", targetAnchor) ??
      (typeof document.getElementById === "function"
        ? document.getElementById(targetAnchor)
        : null);
    if (targetEl && typeof (targetEl as HTMLElement).scrollIntoView === "function") {
      (targetEl as HTMLElement).scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [pendingScrollAnchorId, readerMode]);

  const effectiveState: AtlasReaderState = !selectedNodeId
    ? { status: "idle" }
    : readerState.status === "idle" || readerState.nodeId !== selectedNodeId
      ? { status: "loading", nodeId: selectedNodeId }
      : readerState;

  const readyNode =
    effectiveState.status === "ready" ? effectiveState.result.node : null;

  const cleanActiveBody = useMemo(
    () => (readyNode ? stripCaptureProvenanceFooter(readyNode.body) : ""),
    [readyNode],
  );

  const tocHeadings = useMemo(
    () =>
      readyNode
        ? extractTocHeadings(cleanActiveBody, {
            stripLeadingH1: true,
            maxLevel: 3,
            ...(catalogIndex ? { catalogIndex } : {}),
          })
        : [],
    [readyNode, cleanActiveBody, catalogIndex],
  );

  // Sync Read-Along TOC spine via IntersectionObserver & scroll container in live browser DOM
  useEffect(() => {
    if (!readyNode || readerMode !== "article" || typeof document === "undefined") {
      return;
    }
    const articleEl = articleRef.current;
    if (!articleEl || typeof articleEl.querySelectorAll !== "function") {
      return;
    }

    const scrollHost =
      (typeof articleEl.closest === "function"
        ? (articleEl.closest(".ww-viewport") as HTMLElement | null)
        : null) ?? null;

    const syncFromDom = (): void => {
      if (scrollHost) {
        setScrollProgress(
          computeScrollProgress({
            scrollTop: scrollHost.scrollTop,
            scrollHeight: scrollHost.scrollHeight,
            clientHeight: scrollHost.clientHeight,
          }),
        );
      } else if (typeof window !== "undefined") {
        const docEl = document.documentElement;
        setScrollProgress(
          computeScrollProgress({
            scrollTop: window.scrollY || docEl.scrollTop,
            scrollHeight: docEl.scrollHeight,
            clientHeight: window.innerHeight || docEl.clientHeight,
          }),
        );
      }

      if (tocHeadings.length > 0) {
        const hostTop = scrollHost ? scrollHost.getBoundingClientRect().top : 0;
        const headingNodes = articleEl.querySelectorAll("[data-atlas-markdown-heading]");
        const offsets: Array<{ anchorId: string; top: number }> = [];
        headingNodes.forEach((nodeEl) => {
          const anchor = nodeEl.getAttribute("data-section-anchor");
          if (anchor) {
            offsets.push({
              anchorId: anchor,
              top: nodeEl.getBoundingClientRect().top - hostTop,
            });
          }
        });
        const nextActive = pickActiveTocHeading(tocHeadings, offsets, 128);
        if (nextActive) {
          setActiveHeadingAnchorId(nextActive);
        }
      }
    };

    const eventTarget: EventTarget | null =
      scrollHost ?? (typeof window !== "undefined" ? window : null);
    eventTarget?.addEventListener("scroll", syncFromDom, { passive: true });

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === "function" && tocHeadings.length > 0) {
      try {
        observer = new IntersectionObserver(
          (entries) => {
            const visible = entries
              .filter((entry) => entry.isIntersecting)
              .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
            const firstAnchor = visible[0]?.target.getAttribute("data-section-anchor");
            if (firstAnchor) {
              setActiveHeadingAnchorId(firstAnchor);
            }
          },
          {
            root: scrollHost,
            rootMargin: "-8% 0px -72% 0px",
            threshold: [0, 1],
          },
        );
        articleEl.querySelectorAll("[data-atlas-markdown-heading]").forEach((el) => {
          observer?.observe(el);
        });
      } catch {
        observer = null;
      }
    }

    return () => {
      eventTarget?.removeEventListener("scroll", syncFromDom);
      observer?.disconnect();
    };
  }, [readyNode, readerMode, tocHeadings]);

  // Clear cached L1 peek fallbacks when workspace scope or refresh nonce advances
  useEffect(() => {
    peekEpochRef.current += 1;
    peekRequestedRef.current.clear();
    setPeekFallbacks({});
  }, [scopeMode, workspacePath, refreshNonce]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  // Dismiss Margin Peek or Selection Pill on Escape
  useEffect(() => {
    if ((!peekState && !selectionState) || typeof window === "undefined") {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setPeekState(null);
        setSelectionState(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [peekState, selectionState]);

  // Async `L1` fallback for Right-Margin Peek when `peekCatalogItem.l1Summary` / L0 thesis is absent (`WOS-39`).
  // Track in-flight/completed IDs via ref (never `peekFallbacks` state in deps) and key on `peekTargetId`
  // so setting `"loading"` or re-pinning the same peek cannot self-cancel the in-flight RPC (`WOS-162`).
  const peekTargetId = peekState?.targetId ?? null;
  useEffect(() => {
    if (!peekTargetId) {
      return;
    }
    const targetId = peekTargetId;
    const item = catalogIndex?.get(targetId);
    if (resolveCatalogItemPeekSummary(item, catalogIndex) !== null) {
      return;
    }
    if (peekRequestedRef.current.has(targetId)) {
      return;
    }

    peekRequestedRef.current.add(targetId);
    const epoch = peekEpochRef.current;
    setPeekFallbacks((prev) =>
      prev[targetId] !== undefined
        ? prev
        : {
            ...prev,
            [targetId]: { state: "loading", summary: null },
          },
    );

    const getParams: NodeGetParams = {
      nodeId: targetId,
      resolution: "L1",
      ...buildScopeParams({ mode: scopeMode, ...(workspacePath ? { workspacePath } : {}) }),
    };

    void (async () => {
      try {
        const readNodeAlias = (
          rpc as { readonly readNode?: (params: NodeGetParams) => Promise<NodeGetResult> }
        ).readNode;
        const result =
          typeof readNodeAlias === "function"
            ? await readNodeAlias(getParams)
            : await rpc.getNode(getParams);
        if (unmountedRef.current || peekEpochRef.current !== epoch) {
          return;
        }
        if (!result.node) {
          setPeekFallbacks((prev) => ({
            ...prev,
            [targetId]: { state: "missing", summary: null },
          }));
          return;
        }
        const summary = resolvePeekSummaryFromNodeResult(result, catalogIndex);
        const split = cleanDisplayTitle(result.node.title);
        const cleanTitle = stripInlineMarkdown(
          split.codeTag ? `${split.codeTag}: ${split.headline}` : split.headline,
        );
        const fallbackOriginKind = result.originKind ?? result.node.provenance.originKind;
        const fallbackOriginName =
          result.originWorkspaceName ?? result.node.provenance.originWorkspaceName;
        setPeekFallbacks((prev) => ({
          ...prev,
          [targetId]: {
            state: "ready",
            summary,
            title: cleanTitle,
            status: result.node!.status,
            ...(result.node!.delivery !== undefined ? { delivery: result.node!.delivery } : {}),
            ...(fallbackOriginKind !== undefined ? { originKind: fallbackOriginKind } : {}),
            ...(fallbackOriginName !== undefined
              ? { originWorkspaceName: fallbackOriginName }
              : {}),
            ...(result.originWorkspacePath !== undefined
              ? { originWorkspacePath: result.originWorkspacePath }
              : {}),
            ...(result.owningWorkspaceName !== undefined
              ? { owningWorkspaceName: result.owningWorkspaceName }
              : {}),
            ...(result.owningWorkspacePath !== undefined
              ? { owningWorkspacePath: result.owningWorkspacePath }
              : {}),
            ...(result.isLocal !== undefined ? { isLocal: result.isLocal } : {}),
          },
        }));
      } catch {
        if (!unmountedRef.current && peekEpochRef.current === epoch) {
          setPeekFallbacks((prev) => ({
            ...prev,
            [targetId]: { state: "missing", summary: null },
          }));
        }
      }
    })();
  }, [peekTargetId, catalogIndex, rpc, scopeMode, workspacePath, refreshNonce]);

  const syncProseSelection = useCallback(() => {
    const getSel = globalThis.getSelection;
    if (typeof getSel !== "function") {
      return;
    }
    const sel = getSel();
    if (!sel || sel.isCollapsed) {
      setSelectionState(null);
      setCopiedQuote(false);
      return;
    }

    const text = sel.toString().replace(/\s+/gu, " ").trim();
    if (text.length < 3) {
      setSelectionState(null);
      setCopiedQuote(false);
      return;
    }

    const proseEl = proseHostRef.current;
    if (
      proseEl &&
      typeof proseEl.contains === "function" &&
      ((sel.anchorNode && !proseEl.contains(sel.anchorNode)) ||
        (sel.focusNode && !proseEl.contains(sel.focusNode)))
    ) {
      setSelectionState(null);
      return;
    }

    let selectionRect: SelectionBoxRect = {
      top: 180,
      bottom: 204,
      left: 48,
      right: 280,
    };
    if (typeof sel.getRangeAt === "function" && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (range && typeof range.getBoundingClientRect === "function") {
        const rawRect = range.getBoundingClientRect();
        if (rawRect && (rawRect.width > 0 || rawRect.height > 0 || rawRect.top !== 0)) {
          if (rawRect.height > 200 && typeof range.getClientRects === "function") {
            const clientRects = Array.from(range.getClientRects()).filter(
              (r) => r.width > 0 && r.height > 0 && r.height <= 200,
            );
            selectionRect = clientRects.length > 0 ? toBoxRect(clientRects[0]!) : toBoxRect(rawRect);
          } else {
            selectionRect = toBoxRect(rawRect);
          }
        }
      }
    }

    const articleEl = articleRef.current;
    const stageRect: SelectionBoxRect =
      articleEl && typeof articleEl.getBoundingClientRect === "function"
        ? toBoxRect(articleEl.getBoundingClientRect())
        : { top: 0, bottom: 720, left: 0, right: 640 };

    let headerRect: SelectionBoxRect | null = null;
    if (articleEl && typeof articleEl.querySelector === "function") {
      const headerEl = articleEl.querySelector(".ww-atlas-article-header");
      if (headerEl && typeof headerEl.getBoundingClientRect === "function") {
        headerRect = toBoxRect(headerEl.getBoundingClientRect());
      }
    }

    const headingRects: SelectionBoxRect[] = [];
    if (articleEl && typeof articleEl.querySelectorAll === "function") {
      articleEl.querySelectorAll("h1, h2, h3, h4").forEach((headingEl) => {
        if (typeof headingEl.getBoundingClientRect === "function") {
          headingRects.push(toBoxRect(headingEl.getBoundingClientRect()));
        }
      });
    }

    const pos = computeSelectionPillPosition({
      selectionRect,
      stageRect,
      headingRects,
      headerRect,
    });

    setCopiedQuote(false);
    setSelectionState({
      text,
      top: pos.top,
      left: pos.left,
      adjustedForHeading: pos.adjustedForHeading,
    });
  }, []);

  // Keep browser `selectionchange` synced cleanly while reading
  useEffect(() => {
    if (
      !readyNode ||
      readerMode !== "article" ||
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }
    const handleSelectionChange = (): void => {
      syncProseSelection();
    };
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [readyNode, readerMode, syncProseSelection]);

  const resolveWikilinkTopPx = useCallback((targetId: string): number => {
    const articleEl = articleRef.current;
    const offsetHost = proseHostRef.current ?? articleEl;
    if (articleEl && offsetHost) {
      const chip = findElementByAttributeValue(articleEl, "data-atlas-wikilink", targetId);
      if (
        chip &&
        typeof chip.getBoundingClientRect === "function" &&
        typeof offsetHost.getBoundingClientRect === "function"
      ) {
        const hostTop = offsetHost.getBoundingClientRect().top;
        const chipBottom = chip.getBoundingClientRect().bottom;
        const computed = Math.max(8, Math.round(chipBottom - hostTop + 8));
        lastHoveredChipTopRef.current = computed;
        return computed;
      }
    }
    return lastHoveredChipTopRef.current;
  }, []);

  const handleHoverWikilink = useCallback(
    (targetId: string | null) => {
      clearHoverTimers();
      if (targetId !== null) {
        const anchorTop = resolveWikilinkTopPx(targetId);
        hoverOpenTimerRef.current = setTimeout(() => {
          setPeekState((prev) =>
            prev?.pinned ? prev : { targetId, pinned: false, topPx: anchorTop },
          );
        }, PEEK_HOVER_INTENT_MS);
      } else {
        hoverCloseTimerRef.current = setTimeout(() => {
          setPeekState((prev) => (prev && !prev.pinned ? null : prev));
        }, PEEK_HOVER_CLOSE_MS);
      }
    },
    [clearHoverTimers, resolveWikilinkTopPx],
  );

  const handleClickWikilink = useCallback(
    (targetId: string) => {
      clearHoverTimers();
      const anchorTop = resolveWikilinkTopPx(targetId);
      setPeekState({
        targetId,
        pinned: true,
        topPx: anchorTop,
      });
    },
    [clearHoverTimers, resolveWikilinkTopPx],
  );

  const handleReaderScroll = useCallback(
    (event: {
      readonly currentTarget?: {
        readonly scrollTop?: number;
        readonly scrollHeight?: number;
        readonly clientHeight?: number;
        readonly headingOffsets?: ReadonlyArray<{
          readonly anchorId: string;
          readonly top: number;
        }>;
      };
    }) => {
      const target = event?.currentTarget;
      if (!target) {
        return;
      }
      if (
        typeof target.scrollTop === "number" &&
        typeof target.scrollHeight === "number" &&
        typeof target.clientHeight === "number"
      ) {
        setScrollProgress(
          computeScrollProgress({
            scrollTop: target.scrollTop,
            scrollHeight: target.scrollHeight,
            clientHeight: target.clientHeight,
          }),
        );
      }
      if (target.headingOffsets && tocHeadings.length > 0) {
        const nextActive = pickActiveTocHeading(tocHeadings, target.headingOffsets, 128);
        if (nextActive) {
          setActiveHeadingAnchorId(nextActive);
        }
      }
    },
    [tocHeadings],
  );

  const handleJumpToAnchor = useCallback(
    (anchorId: string) => {
      setReaderMode("article");
      setHighlightedAnchorId(anchorId);
      setPendingScrollAnchorId(anchorId);
      if (tocHeadings.some((heading) => heading.anchorId === anchorId)) {
        setActiveHeadingAnchorId(anchorId);
      }
    },
    [tocHeadings],
  );

  if (hidden) {
    return null;
  }

  if (effectiveState.status === "idle") {
    return (
      <div className="ww-atlas-center" data-atlas-pane="reader">
        <div className="ww-atlas-empty-state" data-atlas-reader-state="idle">
          <h2 className="ww-stub-title">{atlasText(t, "readerEmptyTitle")}</h2>
          <p className="ww-stub-desc">{atlasText(t, "readerEmptyDesc")}</p>
          {onNewNote ? (
            <div>
              <button
                type="button"
                className="ww-btn ww-btn-primary"
                data-atlas-action="empty-new-note"
                onClick={onNewNote}
              >
                + {atlasText(t, "newNote")}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (effectiveState.status === "loading") {
    const knownInCatalog = catalogIndex?.has(effectiveState.nodeId) === true;
    const loadingCopy = knownInCatalog
      ? atlasText(t, "readerLoadingTitle", {
          title: resolveNodeTitle(effectiveState.nodeId, catalogIndex),
        })
      : atlasText(t, "readerLoadingRaw", { id: effectiveState.nodeId });

    return (
      <div className="ww-atlas-center" data-atlas-pane="reader">
        <div className="ww-atlas-article">
          <p className="ww-atlas-caption" data-atlas-reader-state="loading">
            {loadingCopy}
          </p>
        </div>
      </div>
    );
  }

  if (effectiveState.status === "error") {
    if (effectiveState.isNotFound && renderInlineProposals) {
      const syntheticDraft = makeSyntheticDraftNode(effectiveState.nodeId, catalogIndex);
      const draftSlot = renderInlineProposals(syntheticDraft, null);
      if (draftSlot) {
        return (
          <div className="ww-atlas-center" data-atlas-pane="reader">
            <article className="ww-atlas-article" data-atlas-draft-preview={effectiveState.nodeId}>
              <div
                key="inline-proposals"
                className="ww-atlas-inline-proposals"
                data-atlas-inline-proposals="true"
              >
                {draftSlot}
              </div>
            </article>
          </div>
        );
      }
    }

    return (
      <div className="ww-atlas-center" data-atlas-pane="reader">
        <div className="ww-atlas-article">
          <p
            role="alert"
            className="ww-atlas-alert"
            data-atlas-reader-state="error"
            data-atlas-alert="reader"
          >
            {atlasText(t, "readerError", {
              id: effectiveState.nodeId,
              message: effectiveState.message,
            })}
          </p>
        </div>
      </div>
    );
  }

  const {
    node,
    digest,
    outboundEdges,
    inboundEdges,
    inboundWikilinks,
    governanceZone,
  } = effectiveState.result;

  if (!node) {
    if (renderInlineProposals) {
      const syntheticDraft = makeSyntheticDraftNode(effectiveState.nodeId, catalogIndex);
      const draftSlot = renderInlineProposals(syntheticDraft, null);
      if (draftSlot) {
        return (
          <div className="ww-atlas-center" data-atlas-pane="reader">
            <article className="ww-atlas-article" data-atlas-draft-preview={effectiveState.nodeId}>
              <div
                key="inline-proposals"
                className="ww-atlas-inline-proposals"
                data-atlas-inline-proposals="true"
              >
                {draftSlot}
              </div>
            </article>
          </div>
        );
      }
    }

    return (
      <div className="ww-atlas-center" data-atlas-pane="reader">
        <div className="ww-atlas-article">
          <p className="ww-atlas-caption" data-atlas-reader-state="missing">
            {atlasText(t, "readerMissing", { id: effectiveState.nodeId })}
          </p>
        </div>
      </div>
    );
  }

  const activeNode: WikiNode = node;
  /**
   * `D012` (`WOS-82`): non-local documents (`originKind === "inherited-parent"` or
   * `"peer-workspace"`) surface a subtle provenance pill and disable direct local WYSIWYG
   * overwrite with a calm explanation naming the upstream vault (`D003`).
   */
  const originKind =
    (effectiveState.status === "ready" ? effectiveState.result.originKind : undefined) ??
    activeNode.provenance.originKind;
  const originWorkspaceName =
    (effectiveState.status === "ready"
      ? (effectiveState.result.originWorkspaceName ?? effectiveState.result.owningWorkspaceName)
      : undefined) ??
    activeNode.provenance.originWorkspaceName;
  const originWorkspacePath =
    effectiveState.status === "ready"
      ? (effectiveState.result.originWorkspacePath ?? effectiveState.result.owningWorkspacePath)
      : undefined;
  const readOnlyOriginNotice = describeOriginReadOnlyNotice(originKind, originWorkspaceName);
  const isReadOnlyOrigin = readOnlyOriginNotice !== null;
  const { codeTag, headline } = cleanDisplayTitle(activeNode.title);
  const typeLabel = formatNodeTypeLabel(activeNode.type);
  const zone = governanceZone ?? getGovernanceZone(activeNode.type, activeNode.status);
  const requiresStaging = zone === "human-ratified";
  const tiers = resolveAtlasTiers(activeNode, digest);
  const thesis = extractHumanThesis(tiers.l0Signature, activeNode.title);
  const supersededByIds = extractSupersededByIds(inboundEdges);
  const hasInvariants = Object.keys(activeNode.invariants).length > 0;
  const hasTypedCards =
    activeNode.status === "superseded" ||
    activeNode.type === "landmine" ||
    activeNode.type === "killed-approach" ||
    activeNode.type === "non-goal" ||
    hasInvariants;

  const keyPoints = extractAnchoredKeyPoints({
    bodyMarkdown: cleanActiveBody,
    l1Digest: tiers.l1SummaryMarkdown,
    title: activeNode.title,
    maxPoints: 6,
    ...(catalogIndex ? { catalogIndex } : {}),
  });

  const outboundGroups = groupEdgesByVerb(outboundEdges);
  const inboundGroups = groupEdgesByVerb(inboundEdges);
  const extraWikilinks = extraInboundWikilinkSources(
    activeNode.id,
    inboundEdges,
    inboundWikilinks,
  );
  const totalConnections =
    outboundEdges.length + inboundEdges.length + extraWikilinks.length;

  const minutesLeft = estimateReadingMinutesLeft(tiers.tokens.l2, scrollProgress);
  const progressPercent = Math.round(scrollProgress * 100);
  const resolvedActiveHeadingId =
    activeHeadingAnchorId ?? tocHeadings[0]?.anchorId ?? null;

  const peekCatalogItem = peekState ? catalogIndex?.get(peekState.targetId) : undefined;
  const peekFallbackEntry = peekState ? peekFallbacks[peekState.targetId] : undefined;
  const peekDisplayTitle = peekState
    ? peekFallbackEntry?.title ||
      stripInlineMarkdown(resolveNodeTitle(peekState.targetId, catalogIndex))
    : "";
  const peekCatalogSummary = peekState
    ? resolveCatalogItemPeekSummary(peekCatalogItem, catalogIndex)
    : null;
  const peekThesis = peekState
    ? peekCatalogSummary ??
      (peekFallbackEntry?.state === "ready" ? peekFallbackEntry.summary : null) ??
      (peekFallbackEntry?.state === "missing"
        ? atlasText(t, "peekMissingThesis")
        : atlasText(t, "peekLoadingSummary"))
    : "";
  const peekOriginKind = peekCatalogItem?.originKind ?? peekFallbackEntry?.originKind;
  const peekIsLocal =
    peekCatalogItem?.isLocal ??
    peekFallbackEntry?.isLocal ??
    (peekOriginKind ? peekOriginKind === "local" : undefined);
  const peekForeignWorkspacePath =
    peekFallbackEntry?.originWorkspacePath ??
    peekFallbackEntry?.owningWorkspacePath ??
    peekCatalogItem?.owningWorkspacePath;
  const peekForeignWorkspaceName =
    peekFallbackEntry?.originWorkspaceName ??
    peekFallbackEntry?.owningWorkspaceName ??
    peekCatalogItem?.originWorkspaceName ??
    peekCatalogItem?.owningWorkspaceName;
  const isForeignPeek =
    Boolean(peekForeignWorkspacePath) ||
    peekIsLocal === false ||
    peekOriginKind === "inherited-parent" ||
    peekOriginKind === "peer-workspace";

  const topInlineProposals = renderInlineProposals
    ? readerMode === "article"
      ? renderInlineProposals(activeNode, null)
      : renderInlineProposals(activeNode, undefined)
    : null;
  const supportsSectionProposalSlots = Boolean(
    renderInlineProposals &&
      readerMode === "article" &&
      (renderInlineProposals.length >= 2 ||
        (isValidElement(topInlineProposals) &&
          topInlineProposals.props !== null &&
          typeof topInlineProposals.props === "object" &&
          "sectionAnchorId" in topInlineProposals.props)),
  );

  function startConcisenessRewrite(selectedText: string): void {
    const requestId = simplifyRequestSeqRef.current + 1;
    simplifyRequestSeqRef.current = requestId;
    setConcisenessDraft({
      requestId,
      originalText: selectedText,
      candidateText: selectedText,
      loading: true,
      unavailableReason: null,
      saving: false,
      error: null,
      receipt: null,
    });
    const sel = globalThis.getSelection?.();
    if (typeof sel?.removeAllRanges === "function") {
      sel.removeAllRanges();
    }
    setSelectionState(null);

    void (async () => {
      try {
        const result = await rewritePassageSimpler(rpc, {
          passage: selectedText,
          nodeTitle: activeNode.title,
          nodeId: activeNode.id,
          nodeType: activeNode.type,
          ...(scope.workspacePath ? { workspacePath: scope.workspacePath } : {}),
        });
        if (result.available === false) {
          setSimplifyRuntimeUnavailable(true);
          setConcisenessDraft((prev) =>
            prev && prev.requestId === requestId ? null : prev,
          );
          return;
        }
        setConcisenessDraft((prev) => {
          if (!prev || prev.requestId !== requestId) {
            return prev;
          }
          if (result.synthesisMode === "unavailable") {
            return {
              ...prev,
              loading: false,
              candidateText: selectedText,
              unavailableReason: result.reason || atlasText(t, "rewriteUnavailableNotice"),
            };
          }
          return {
            ...prev,
            loading: false,
            candidateText: result.simplifiedPassage,
            unavailableReason: null,
          };
        });
      } catch (err) {
        setConcisenessDraft((prev) => {
          if (!prev || prev.requestId !== requestId) {
            return prev;
          }
          if (err instanceof WikiWizRpcClientError && err.code === "UNIMPLEMENTED") {
            return {
              ...prev,
              loading: false,
              unavailableReason: atlasText(t, "rewriteUnavailableNotice"),
            };
          }
          return {
            ...prev,
            loading: false,
            error: describeAtlasRpcError(err),
          };
        });
      }
    })();
  }

  async function submitConcisenessRewrite(): Promise<void> {
    if (!concisenessDraft) {
      return;
    }
    const { updatedMarkdown } = replaceSelectedPassageInMarkdown(
      activeNode.rawMarkdown,
      concisenessDraft.originalText,
      concisenessDraft.candidateText.trim(),
      catalogIndex,
    );

    setConcisenessDraft((prev) =>
      prev ? { ...prev, saving: true, error: null } : null,
    );

    try {
      const saveResult: AtlasSaveNodeResult = await rpc.saveAtlasNode({
        ...(scope.workspacePath ? { workspacePath: scope.workspacePath } : {}),
        mode: requiresStaging ? "stage-proposal" : "auto-governed",
        operation: "patch-node",
        nodeId: activeNode.id,
        candidateNodeType: activeNode.type,
        candidateEpistemicStatus: activeNode.status,
        targetRelativePath: activeNode.provenance.relativePath,
        rawMarkdown: updatedMarkdown,
        baseContentSha256: activeNode.provenance.contentSha256,
        rationale: "Simplify selected passage for clarity",
        ...(activeNode.scopes.length > 0 ? { scopes: activeNode.scopes } : {}),
      });

      if (saveResult.outcome === "staged-proposal") {
        setConcisenessDraft((prev) =>
          prev
            ? {
                ...prev,
                saving: false,
                receipt: {
                  kind: "staged-proposal",
                  proposalId: saveResult.proposal.proposalId,
                },
              }
            : null,
        );
      } else {
        setConcisenessDraft((prev) =>
          prev
            ? {
                ...prev,
                saving: false,
                receipt: {
                  kind: "saved-direct",
                  nodeId: saveResult.node.id,
                },
              }
            : null,
        );
        onSavedRewrite?.(saveResult.node.id);
      }
    } catch (err) {
      setConcisenessDraft((prev) =>
        prev
          ? {
              ...prev,
              saving: false,
              error: atlasText(t, "saveError", { message: describeAtlasRpcError(err) }),
            }
          : null,
      );
    }
  }

  function handleCopyQuote(): void {
    if (!selectionState) {
      return;
    }
    const formatted = `“${selectionState.text}” · ${resolveNodeTitle(activeNode.id, catalogIndex)}`;
    const hostCopyText: HostCopyTextFn | undefined =
      copyText ??
      (typeof rpc.copyText === "function"
        ? async (text: string): Promise<boolean> => {
            try {
              const res = await rpc.copyText!({ text });
              return Boolean(res?.copied);
            } catch {
              return false;
            }
          }
        : undefined);
    void copyTextToClipboard(formatted, {
      hostCopyText,
      preferHostFirst: preferHostCopyFirst,
    }).then((copied) => {
      if (!unmountedRef.current) {
        setCopiedQuote(copied);
      }
    });
  }

  return (
    <Fragment>
      <div
        className="ww-atlas-center"
        data-atlas-pane="reader"
        data-atlas-scroll-progress={progressPercent}
        {...({ onScroll: handleReaderScroll } as Record<string, unknown>)}
      >
        <article
          ref={(el) => {
            articleRef.current = el;
          }}
          className="ww-atlas-article"
        >
          <header className="ww-atlas-article-header">
            <div className="ww-atlas-top-controls">
              <div
                className="ww-atlas-segmented"
                role="group"
                aria-label={atlasText(t, "readerModeGroupLabel")}
                data-atlas-reader-mode-switch="true"
              >
                {ATLAS_PRIMARY_READER_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className="ww-atlas-segment-btn"
                    data-atlas-reader-mode={mode}
                    aria-pressed={readerMode === mode ? "true" : "false"}
                    onClick={() => setReaderMode(mode)}
                  >
                    {atlasText(t, PRIMARY_MODE_LABELS[mode])}
                  </button>
                ))}
              </div>

              <div className="ww-atlas-secondary-actions">
                {onEditNode ? (
                  <button
                    type="button"
                    className="ww-atlas-text-btn"
                    data-atlas-action="edit-node"
                    data-read-only={isReadOnlyOrigin ? "true" : "false"}
                    {...(isReadOnlyOrigin
                      ? {
                          disabled: true,
                          title: boundaryText(
                            t,
                            readOnlyOriginNotice.labelKey,
                            readOnlyOriginNotice.labelParams,
                          ),
                          "aria-describedby": "ww-atlas-origin-readonly",
                        }
                      : {})}
                    onClick={() => {
                      if (isReadOnlyOrigin) {
                        return;
                      }
                      onEditNode(activeNode);
                    }}
                  >
                    {atlasText(t, "editAction")}
                  </button>
                ) : null}

                <button
                  type="button"
                  className="ww-atlas-text-btn"
                  data-atlas-reader-mode="source"
                  data-atlas-action="toggle-source"
                  aria-pressed={readerMode === "source" ? "true" : "false"}
                  onClick={() =>
                    setReaderMode((prev) => (prev === "source" ? "article" : "source"))
                  }
                >
                  {atlasText(t, "modeSource")}
                </button>
              </div>
            </div>

            <h1 className="ww-atlas-headline" dir="auto" data-atlas-node-title="true">
              {renderHeadlineInline(headline, "reader-h1")}
            </h1>

            <div className="ww-atlas-meta-bar">
              <div className="ww-atlas-badges">
                {codeTag ? (
                  <span className="ww-atlas-code-tag" data-atlas-code-tag={codeTag}>
                    {codeTag}
                  </span>
                ) : null}
                <span className="ww-atlas-type-meta" data-atlas-node-type={activeNode.type}>
                  {typeLabel}
                </span>
                <CertificationBadge status={activeNode.status} dataBadge="status" />
                <DeliveryBadge delivery={activeNode.delivery} dataBadge="delivery" />
                {activeNode.needsReview ? (
                  <span
                    className="ww-ds-badge ww-ds-tone-caution"
                    data-atlas-badge="needs-review"
                  >
                    {atlasText(t, "needsReview")}
                  </span>
                ) : null}
                <DocumentOriginPill
                  t={t}
                  originKind={originKind}
                  originWorkspaceName={originWorkspaceName}
                />
              </div>
            </div>

            {readOnlyOriginNotice ? (
              <p
                className="ww-stage-readonly-notice"
                id="ww-atlas-origin-readonly"
                data-atlas-readonly-notice="true"
                data-origin-kind={originKind ?? "local"}
              >
                <span>
                  {boundaryText(
                    t,
                    readOnlyOriginNotice.labelKey,
                    readOnlyOriginNotice.labelParams,
                  )}
                </span>
                {originWorkspacePath && typeof onJumpToWorkspace === "function" ? (
                  <button
                    type="button"
                    className="ww-atlas-text-btn"
                    style={{ marginLeft: "10px" }}
                    data-atlas-readonly-jump={originWorkspacePath}
                    onClick={() => onJumpToWorkspace(originWorkspacePath, activeNode.id)}
                  >
                    {`Open in ${originWorkspaceName ?? "owning vault"} \u2192`}
                  </button>
                ) : null}
              </p>
            ) : null}
          </header>

          {topInlineProposals ? (
            <div
              key="inline-proposals"
              className="ww-atlas-inline-proposals"
              data-atlas-inline-proposals="true"
            >
              {topInlineProposals}
            </div>
          ) : null}

          {concisenessDraft ? (
            <section
              key="conciseness-draft"
              className="ww-atlas-rewrite-card"
              aria-label={atlasText(t, "rewriteCardTitle")}
              data-atlas-rewrite-draft="true"
              data-atlas-rewrite-requires-staging={requiresStaging ? "true" : "false"}
            >
              <div className="ww-atlas-rewrite-head">
                <h2 className="ww-atlas-rewrite-title">
                  {atlasText(t, "rewriteCardTitle")}
                </h2>
                <p className="ww-atlas-rewrite-sub">
                  {atlasText(
                    t,
                    requiresStaging
                      ? "rewriteCardSubtitleRatified"
                      : "rewriteCardSubtitleDraft",
                  )}
                </p>
              </div>

              <div className="ww-atlas-rewrite-diff">
                <p
                  className="ww-atlas-rewrite-original"
                  data-atlas-rewrite-original="true"
                >
                  {concisenessDraft.originalText}
                </p>
                {concisenessDraft.loading ? (
                  <p
                    role="status"
                    className="ww-atlas-rewrite-status"
                    data-atlas-rewrite-loading="true"
                  >
                    {atlasText(t, "rewriteLoading")}
                  </p>
                ) : null}
                {concisenessDraft.unavailableReason ? (
                  <p
                    role="status"
                    className="ww-atlas-rewrite-status"
                    data-atlas-rewrite-unavailable="true"
                  >
                    {concisenessDraft.unavailableReason}
                  </p>
                ) : null}
                <textarea
                  className="ww-atlas-rewrite-textarea"
                  aria-label={atlasText(t, "rewriteCandidateLabel")}
                  data-atlas-rewrite-field="candidate"
                  disabled={concisenessDraft.loading}
                  value={concisenessDraft.candidateText}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setConcisenessDraft((prev) =>
                      prev ? { ...prev, candidateText: value } : null,
                    );
                  }}
                />
              </div>

              {concisenessDraft.error ? (
                <p role="alert" className="ww-atlas-alert" data-atlas-alert="rewrite">
                  {concisenessDraft.error}
                </p>
              ) : null}

              {concisenessDraft.receipt ? (
                <div
                  role="status"
                  className="ww-atlas-editor-outcome"
                  data-atlas-rewrite-outcome={concisenessDraft.receipt.kind}
                >
                  <span>
                    {concisenessDraft.receipt.kind === "staged-proposal"
                      ? atlasText(t, "rewriteStagedReceipt", {
                          id: concisenessDraft.receipt.proposalId,
                        })
                      : atlasText(t, "rewriteSavedReceipt")}
                  </span>
                </div>
              ) : null}

              <div className="ww-atlas-rewrite-actions">
                <button
                  type="button"
                  className="ww-btn ww-btn-primary"
                  data-atlas-rewrite-action="submit"
                  disabled={
                    concisenessDraft.loading ||
                    concisenessDraft.saving ||
                    concisenessDraft.candidateText.trim().length === 0
                  }
                  onClick={() => {
                    void submitConcisenessRewrite();
                  }}
                >
                  {atlasText(
                    t,
                    requiresStaging ? "rewriteStageProposal" : "rewriteApplyDirect",
                  )}
                </button>

                {onEditNode ? (
                  <button
                    type="button"
                    className="ww-btn"
                    data-atlas-rewrite-action="open-editor"
                    onClick={() => {
                      const { updatedMarkdown } = replaceSelectedPassageInMarkdown(
                        activeNode.rawMarkdown,
                        concisenessDraft.originalText,
                        concisenessDraft.candidateText.trim(),
                        catalogIndex,
                      );
                      const targetPassage = concisenessDraft.candidateText.trim();
                      setConcisenessDraft(null);
                      onEditNode(activeNode, {
                        focusPassage: targetPassage,
                        initialRawMarkdown: updatedMarkdown,
                        initialRationale: "Simplify selected passage for clarity",
                      });
                    }}
                  >
                    {atlasText(t, "rewriteOpenEditor")}
                  </button>
                ) : null}

                <button
                  type="button"
                  className="ww-atlas-text-btn"
                  data-atlas-rewrite-action="dismiss"
                  onClick={() => setConcisenessDraft(null)}
                >
                  {atlasText(t, "rewriteDismiss")}
                </button>
              </div>
            </section>
          ) : null}

          {readerMode !== "source" && hasTypedCards ? (
            <div key="typed-cards" className="ww-atlas-typed-cards">
              {activeNode.status === "superseded" ? (
                <SupersessionBanner
                  supersededByIds={supersededByIds}
                  {...(catalogIndex ? { catalogIndex } : {})}
                  onSelectNode={onSelectNode}
                />
              ) : null}
              <GuardrailBanner type={activeNode.type} />
              <InvariantsSpecTable invariants={activeNode.invariants} />
            </div>
          ) : null}

          {readerMode === "article" ? (
            <div
              key="prose-host"
              ref={(el) => {
                proseHostRef.current = el;
              }}
              className="ww-atlas-prose-host"
              data-atlas-mode-content="article"
              data-atlas-prose-host="true"
              onMouseUp={syncProseSelection}
              onKeyUp={syncProseSelection}
            >
              <AtlasMarkdownProse
                body={cleanActiveBody}
                {...(catalogIndex ? { catalogIndex } : {})}
                onSelectNode={handleClickWikilink}
                onHoverWikilink={handleHoverWikilink}
                highlightedAnchorId={highlightedAnchorId}
                {...(supportsSectionProposalSlots && renderInlineProposals
                  ? {
                      renderAfterHeading: (anchorId, level) => {
                        if (level > 2) {
                          return null;
                        }
                        const sectionSlot = renderInlineProposals(activeNode, anchorId);
                        if (!sectionSlot) {
                          return null;
                        }
                        return (
                          <div
                            className="ww-atlas-inline-proposals"
                            data-atlas-inline-proposals="section"
                            data-atlas-section-proposals={anchorId}
                          >
                            {sectionSlot}
                          </div>
                        );
                      },
                    }
                  : {})}
                stripLeadingH1={true}
              />
            </div>
          ) : null}

          {selectionState && readerMode === "article" && !isReadOnlyOrigin ? (
            <div
              key="selection-pill"
              className="ww-atlas-selection-pill"
              role="toolbar"
              aria-label={atlasText(t, "selectionToolbarLabel")}
              data-atlas-selection-pill="true"
              data-adjusted-for-heading={selectionState.adjustedForHeading ? "true" : "false"}
              onMouseDown={(event) => {
                event.preventDefault?.();
              }}
              style={{
                top: `${selectionState.top}px`,
                left: `${selectionState.left}px`,
              }}
            >
              {showRewriteSimpler ? (
                <Fragment>
                  <button
                    type="button"
                    className="ww-atlas-pill-btn"
                    data-atlas-selection-action="rewrite-simpler"
                    onClick={() => {
                      startConcisenessRewrite(selectionState.text);
                    }}
                  >
                    {atlasText(t, "selectionRewriteSimpler")}
                  </button>

                  <span className="ww-atlas-pill-sep" aria-hidden="true">
                    ·
                  </span>
                </Fragment>
              ) : null}

              <button
                type="button"
                className="ww-atlas-pill-btn"
                data-atlas-selection-action="edit-in-place"
                onClick={() => {
                  const selectedPassage = selectionState.text;
                  setSelectionState(null);
                  onEditNode?.(activeNode, { focusPassage: selectedPassage });
                }}
              >
                {atlasText(t, "selectionEditInPlace")}
              </button>

              <span className="ww-atlas-pill-sep" aria-hidden="true">
                ·
              </span>

              <button
                type="button"
                className="ww-atlas-pill-btn"
                data-atlas-selection-action="copy-quote"
                data-atlas-selection-copied={copiedQuote ? "true" : "false"}
                onClick={handleCopyQuote}
              >
                {atlasText(t, copiedQuote ? "selectionCopiedQuote" : "selectionCopyQuote")}
              </button>
            </div>
          ) : null}

          {readerMode === "keypoints" ? (
            <div className="ww-atlas-keypoints" data-atlas-mode-content="keypoints">
              {thesis.length > 0 ? (
                <p className="ww-atlas-thesis-lead" data-atlas-keypoints-thesis="true">
                  {thesis}
                </p>
              ) : null}

              {keyPoints.length > 0 ? (
                <ol className="ww-atlas-keypoints-list" data-atlas-keypoints-list="true">
                  {keyPoints.map((point) => (
                    <li
                      key={point.number}
                      className="ww-atlas-keypoint-row"
                      data-atlas-keypoint={point.number}
                      data-atlas-keypoint-anchor={point.anchorId}
                    >
                      <span className="ww-atlas-keypoint-num">{point.number}</span>
                      <div className="ww-atlas-keypoint-body">
                        <p className="ww-atlas-keypoint-text">{point.text}</p>
                        <span className="ww-atlas-keypoint-section">
                          {point.sectionTitle}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ww-atlas-keypoint-jump"
                        data-atlas-keypoint-jump={point.anchorId}
                        onClick={() => handleJumpToAnchor(point.anchorId)}
                      >
                        {atlasText(t, "keyPointJump")}
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="ww-atlas-caption">{atlasText(t, "keyPointsEmpty")}</p>
              )}
            </div>
          ) : null}

          {readerMode === "source" ? (
            <div className="ww-prose-code-block" data-atlas-mode-content="source">
              <div className="ww-atlas-source-header">
                <span>{activeNode.provenance.relativePath}</span>
                <span>{atlasText(t, "sourceMetaTokens", { count: tiers.tokens.l2 })}</span>
              </div>
              <pre className="ww-prose-pre" data-atlas-raw-markdown="true">
                <code>{tiers.l2RawMarkdown}</code>
              </pre>
            </div>
          ) : null}
        </article>
      </div>

      <div className="ww-atlas-rail" data-atlas-rail="true" data-atlas-pane="rail">
        {peekState ? (
          <aside
            className="ww-atlas-peek-card"
            role="dialog"
            aria-label={peekDisplayTitle}
            data-atlas-margin-peek={peekState.targetId}
            data-pinned={peekState.pinned ? "true" : "false"}
            onMouseEnter={() => {
              if (hoverCloseTimerRef.current !== null) {
                clearTimeout(hoverCloseTimerRef.current);
                hoverCloseTimerRef.current = null;
              }
            }}
            onMouseLeave={() => {
              if (!peekState.pinned) {
                hoverCloseTimerRef.current = setTimeout(() => {
                  setPeekState((prev) => (prev && !prev.pinned ? null : prev));
                }, PEEK_HOVER_CLOSE_MS);
              }
            }}
          >
            <div className="ww-atlas-peek-top">
              <div className="ww-atlas-peek-badges">
                {peekCatalogItem ? (
                  <>
                    <CertificationBadge
                      status={peekCatalogItem.status}
                      dataBadge="peek-status"
                    />
                    <DeliveryBadge
                      delivery={peekCatalogItem.delivery}
                      dataBadge="peek-delivery"
                    />
                  </>
                ) : peekFallbackEntry?.status ? (
                  <>
                    <CertificationBadge
                      status={peekFallbackEntry.status}
                      dataBadge="peek-status"
                    />
                    <DeliveryBadge
                      delivery={peekFallbackEntry.delivery}
                      dataBadge="peek-delivery"
                    />
                  </>
                ) : (
                  <span className="ww-ds-badge ww-ds-tone-muted" data-atlas-badge="peek-status">
                    {formatNodeTypeLabel("note")}
                  </span>
                )}
                {isForeignPeek && peekForeignWorkspaceName ? (
                  <span className="ww-ds-badge ww-ds-tone-info" data-atlas-peek-origin="true">
                    {`Lives in ${peekForeignWorkspaceName}`}
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                className="ww-atlas-text-btn"
                data-atlas-peek-close="true"
                onClick={() => setPeekState(null)}
              >
                {atlasText(t, "peekClose")}
              </button>
            </div>

            <h3 className="ww-atlas-peek-title" data-atlas-peek-title="true">
              {peekDisplayTitle}
            </h3>

            <p className="ww-atlas-peek-thesis" data-atlas-peek-thesis="true">
              {peekThesis}
            </p>

            <div className="ww-atlas-peek-footer">
              {isForeignPeek && peekForeignWorkspacePath && typeof onJumpToWorkspace === "function" ? (
                <button
                  type="button"
                  className="ww-atlas-peek-open-btn"
                  data-atlas-peek-jump={peekForeignWorkspacePath}
                  data-atlas-peek-open={peekState.targetId}
                  onClick={() => {
                    const targetId = peekState.targetId;
                    setPeekState(null);
                    onJumpToWorkspace(peekForeignWorkspacePath, targetId);
                  }}
                >
                  {`Open in ${peekForeignWorkspaceName ?? "connected vault"} \u2192`}
                </button>
              ) : (
                <button
                  type="button"
                  className="ww-atlas-peek-open-btn"
                  data-atlas-peek-open={peekState.targetId}
                  onClick={() => {
                    const targetId = peekState.targetId;
                    setPeekState(null);
                    onSelectNode(targetId);
                  }}
                >
                  {atlasText(t, "peekOpenFull")}
                </button>
              )}
            </div>
          </aside>
        ) : null}

        <aside
          className="ww-atlas-toc-spine"
          data-atlas-pane="toc-spine"
          aria-label={atlasText(t, "tocHeading")}
        >
        <section className="ww-atlas-toc-section" data-atlas-toc-section="toc">
          <div className="ww-atlas-toc-head">
            <h2 className="ww-atlas-toc-title">{atlasText(t, "tocHeading")}</h2>
            <span
              className="ww-atlas-min-left ww-tabular-nums"
              data-atlas-reading-time="true"
            >
              {atlasText(t, "tocMinutesLeft", { count: minutesLeft })}
            </span>
          </div>

          {tocHeadings.length > 0 ? (
            <div className="ww-atlas-toc-body">
              <div
                className="ww-atlas-toc-track"
                data-atlas-toc-progress={progressPercent}
                aria-hidden="true"
              >
                <div
                  className="ww-atlas-toc-track-fill"
                  style={{ height: `${progressPercent}%` }}
                />
              </div>

              <ul className="ww-atlas-toc-list">
                {tocHeadings.map((heading) => {
                  const isActive = resolvedActiveHeadingId === heading.anchorId;
                  return (
                    <li
                      key={heading.anchorId}
                      className="ww-atlas-toc-item"
                      data-atlas-toc-item={heading.anchorId}
                      data-active={isActive ? "true" : "false"}
                    >
                      <span
                        className="ww-atlas-toc-dot"
                        data-atlas-toc-dot={isActive ? "active" : "idle"}
                        aria-hidden="true"
                      />
                      <button
                        type="button"
                        className="ww-atlas-toc-link"
                        data-atlas-toc-link={heading.anchorId}
                        data-level={heading.level}
                        aria-current={isActive ? "location" : undefined}
                        onClick={() => handleJumpToAnchor(heading.anchorId)}
                      >
                        {heading.title}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="ww-atlas-caption" data-atlas-toc-empty="true">
              {atlasText(t, "tocNoSections")}
            </p>
          )}
        </section>

        {totalConnections > 0 ? (
          <section
            className="ww-atlas-connections-card"
            data-atlas-connections-card="true"
            data-expanded={connectionsExpanded ? "true" : "false"}
          >
            <button
              type="button"
              className="ww-atlas-connections-toggle"
              data-atlas-action="toggle-connections"
              aria-expanded={connectionsExpanded}
              onClick={() => setConnectionsExpanded((prev) => !prev)}
            >
              <span>
                {atlasText(t, "connectionsCount", { count: totalConnections })}
              </span>
              <span aria-hidden="true">{connectionsExpanded ? "▾" : "▸"}</span>
            </button>

            {connectionsExpanded ? (
              <div className="ww-atlas-connections-body" data-atlas-connections-body="true">
                {outboundGroups.map((group) => (
                  <ConnectionGroupView
                    key={`outbound-${group.verb}`}
                    t={t}
                    direction="outbound"
                    group={group}
                    {...(catalogIndex ? { catalogIndex } : {})}
                    onSelectNode={onSelectNode}
                  />
                ))}

                {inboundGroups.map((group) => (
                  <ConnectionGroupView
                    key={`inbound-${group.verb}`}
                    t={t}
                    direction="inbound"
                    group={group}
                    {...(catalogIndex ? { catalogIndex } : {})}
                    onSelectNode={onSelectNode}
                  />
                ))}

                {extraWikilinks.length > 0 ? (
                  <div className="ww-atlas-conn-group" data-atlas-edge-group="inbound:wikilink">
                    <span className="ww-atlas-conn-verb">
                      {atlasText(t, "inspectorReferencedIn")}
                    </span>
                    <div className="ww-atlas-conn-list">
                      {extraWikilinks.map((sourceId) => (
                        <button
                          key={`wl-${sourceId}`}
                          type="button"
                          className="ww-atlas-conn-link"
                          data-atlas-edge="inbound-wikilink"
                          data-atlas-edge-target={sourceId}
                          onClick={() => onSelectNode(sourceId)}
                        >
                          {stripInlineMarkdown(resolveNodeTitle(sourceId, catalogIndex))}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
        </aside>
      </div>
    </Fragment>
  );
}
