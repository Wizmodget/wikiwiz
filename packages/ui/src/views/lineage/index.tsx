/**
 * Interactive 4-Column Bezier `System flow` Explorer (`src/client/views/lineage/index.tsx` — `WOS-29`).
 *
 * Implements `D005` & `wiki/specs/spec-human-ui-and-reading-ergonomics.md`:
 * - 4 left-to-right sentence-case columns:
 *   *Why we build* → *Decisions* → *Live systems* → *Guardrails*
 * - Quiet 2-line `400`/`500` cards (`cleanDisplayTitle` headline + 1-line `Decision D001` /
 *   `Specification · In progress` subtitle) with concentric `13px`/`20px` radii, zero raw slugs,
 *   and zero uppercase eyebrows.
 * - Smooth cubic Bezier `<svg>` connector layer (`M x1 y1 C ...`) measured via
 *   `getBoundingClientRect` inside `useEffect` / `requestAnimationFrame` + `ResizeObserver` with
 *   deterministic fallback coordinates for headless Node tests.
 * - Hover & click trace highlighting (defaulting initial selection to `focalNodeId` or `D001` /
 *   `vision`) lighting connected upstream roots & downstream dependents in
 *   `--dsw-alias-brand-primary` (`stroke-width: 2.2`) while softly dimming unrelated cards and
 *   paths (`opacity: 0.32`).
 * - Clean bottom **Impact Detail Bar** showing the focused document's full human title, 1-sentence
 *   thesis (`extractHumanThesis`), plain-English connection count (*Grounded in X · Shapes Y systems*),
 *   and a primary `Read document` button calling `navigation.openAtlas(node.id)`.
 */

import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JSX } from "react";
import type {
  GraphImpactParams,
  GraphImpactResult,
  LineageGraphNode,
  WikiWebScopeMode,
} from "../../contracts.js";
import type { WikiWebLineageViewProps } from "../../contracts.js";
import { buildNodeTitleIndex } from "../../design-system/index.js";
import {
  areFlowStagesEquivalent,
  buildFallbackFlowStage,
  computeStageBezierConnectors,
  measureDomFlowStage,
  type ComputedBezierConnector,
  type FlowColumnPositionInput,
  type FlowStageGeometry,
  type MeasurableElement,
} from "./geometry.js";
import {
  createLineageTranslator,
  FLOW_COLUMN_TITLE_KEYS,
} from "./locales.js";
import {
  buildFlowCausalGraph,
  buildLoadedNodeMap,
  computeFlowTrace,
  countGraphAttentionItems,
  describeLineageError,
  EMPTY_FLOW_CAUSAL_GRAPH,
  EMPTY_GROUPED_FLOW_STAGE,
  filterLocalAndLinkedGraphNodes,
  groupNodesIntoFlowColumns,
  isFlowStageEmpty,
  isForeignLineageNode,
  resolveCardFlowState,
  resolveConnectorFlowState,
  resolveDefaultFlowFocusId,
  resolveFlowCardDisplay,
  resolveFocalBarDisplay,
  resolveLineageForeignOwnerLabel,
  resolveRelationRoleFromState,
  type FlowColumnBucket,
  type LineageViewState,
} from "./model.js";
import { LINEAGE_VIEW_CSS } from "./styles.js";

type LineageRequestState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly result: GraphImpactResult }
  | { readonly kind: "error"; readonly error: unknown };

interface SelectionOverrideState {
  readonly propAnchor: string | null;
  readonly mode: "default" | "selected" | "cleared";
  readonly nodeId: string | null;
}

interface GlobalViewportRuntime {
  readonly requestAnimationFrame?: (cb: () => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  readonly ResizeObserver?: new (
    cb: () => void,
  ) => {
    observe: (target: unknown) => void;
    disconnect: () => void;
  };
  readonly addEventListener?: (type: string, listener: () => void) => void;
  readonly removeEventListener?: (type: string, listener: () => void) => void;
}

export interface LineageViewComponentProps extends WikiWebLineageViewProps {
  /** Deprecated legacy scope-mode prop accepted and ignored until `WOS-144` removes it (`D021`). */
  readonly scopeMode?: WikiWebScopeMode;
  /** Optional 1-click jump to owning project for linked external reference cards (`D021` §3). */
  readonly onJumpToWorkspace?: (workspacePath: string, nodeId?: string) => void;
}

export function LineageView({
  rpc,
  scope,
  locale,
  t,
  navigation,
  catalogItems,
  catalogIndex,
  focalNodeId,
  onSelectFocalNode,
  onJumpToWorkspace,
}: LineageViewComponentProps): JSX.Element {
  const translate = useMemo(
    () => createLineageTranslator(t, locale),
    [t, locale],
  );

  const effectiveCatalogIndex = useMemo(
    () =>
      catalogIndex ??
      (catalogItems !== undefined ? buildNodeTitleIndex(catalogItems) : undefined),
    [catalogIndex, catalogItems],
  );

  const [reloadToken, setReloadToken] = useState(0);
  const [request, setRequest] = useState<LineageRequestState>({ kind: "loading" });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [selectionState, setSelectionState] = useState<SelectionOverrideState>({
    propAnchor: focalNodeId,
    mode: "default",
    nodeId: null,
  });

  // Synchronize internal selection override if parent `focalNodeId` prop changes.
  const effectiveSelection: SelectionOverrideState =
    selectionState.propAnchor === focalNodeId
      ? selectionState
      : { propAnchor: focalNodeId, mode: "default", nodeId: null };

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const cardElementsRef = useRef<Map<string, MeasurableElement>>(new Map());
  const [measuredGeometry, setMeasuredGeometry] =
    useState<FlowStageGeometry | null>(null);

  const registerCardElement = useCallback(
    (nodeId: string, element: HTMLElement | null) => {
      if (element) {
        cardElementsRef.current.set(nodeId, element);
      } else {
        cardElementsRef.current.delete(nodeId);
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setRequest({ kind: "loading" });
    setHoveredNodeId(null);
    setMeasuredGeometry(null);

    const params: GraphImpactParams = {
      scopeMode: scope.mode,
      ...(scope.workspacePath !== undefined
        ? { workspacePath: scope.workspacePath }
        : {}),
    };

    const load = async (): Promise<void> => {
      try {
        const result = await rpc.getGraphImpact(params, {
          signal: controller.signal,
        });
        if (!cancelled) {
          setRequest({ kind: "ready", result });
        }
      } catch (error) {
        if (!cancelled) {
          setRequest({ kind: "error", error });
        }
      }
    };
    void load();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [rpc, scope.mode, scope.workspacePath, reloadToken]);

  const visibleGraphNodes = useMemo(
    () =>
      request.kind === "ready"
        ? filterLocalAndLinkedGraphNodes(request.result.nodes, request.result.edges)
        : [],
    [request],
  );

  const loadedNodeMap = useMemo(
    () => buildLoadedNodeMap(visibleGraphNodes),
    [visibleGraphNodes],
  );

  const localFlowNodes = useMemo(
    () => visibleGraphNodes.filter((node) => !isForeignLineageNode(node)),
    [visibleGraphNodes],
  );

  const foreignLinksByLocalNodeId = useMemo(() => {
    const map = new Map<string, readonly LineageGraphNode[]>();
    if (request.kind !== "ready") {
      return map;
    }
    const byLocal = new Map<string, Map<string, LineageGraphNode>>();
    const attach = (localId: string, foreignNode: LineageGraphNode): void => {
      let bucket = byLocal.get(localId);
      if (!bucket) {
        bucket = new Map<string, LineageGraphNode>();
        byLocal.set(localId, bucket);
      }
      if (!bucket.has(foreignNode.id)) {
        bucket.set(foreignNode.id, foreignNode);
      }
    };
    for (const edge of request.result.edges) {
      if (edge.isExternalUri) {
        continue;
      }
      const fromNode = loadedNodeMap.get(edge.sourceId);
      const toNode = loadedNodeMap.get(edge.targetId);
      if (!fromNode || !toNode) {
        continue;
      }
      const fromForeign = isForeignLineageNode(fromNode);
      const toForeign = isForeignLineageNode(toNode);
      if (!fromForeign && toForeign) {
        attach(fromNode.id, toNode);
      } else if (fromForeign && !toForeign) {
        attach(toNode.id, fromNode);
      }
    }
    for (const [localId, bucket] of byLocal) {
      map.set(localId, [...bucket.values()]);
    }
    return map;
  }, [request, loadedNodeMap]);

  const flowStage = useMemo(
    () =>
      request.kind === "ready"
        ? groupNodesIntoFlowColumns(localFlowNodes, request.result.edges)
        : EMPTY_GROUPED_FLOW_STAGE,
    [request, localFlowNodes],
  );

  const causalGraph = useMemo(
    () =>
      request.kind === "ready"
        ? buildFlowCausalGraph(flowStage, request.result.edges)
        : EMPTY_FLOW_CAUSAL_GRAPH,
    [request, flowStage],
  );

  const attentionCount = useMemo(
    () =>
      request.kind === "ready"
        ? countGraphAttentionItems(
            visibleGraphNodes,
            request.result.anomalies,
          )
        : 0,
    [request, visibleGraphNodes],
  );

  const selectedNodeId = useMemo((): string | null => {
    if (request.kind !== "ready" || isFlowStageEmpty(flowStage)) {
      return null;
    }
    if (effectiveSelection.mode === "cleared") {
      return null;
    }
    if (
      effectiveSelection.mode === "selected" &&
      effectiveSelection.nodeId !== null &&
      flowStage.flowNodeMap.has(effectiveSelection.nodeId)
    ) {
      return effectiveSelection.nodeId;
    }
    return resolveDefaultFlowFocusId(
      flowStage.flowNodes,
      flowStage.flowNodeMap,
      focalNodeId,
    );
  }, [request.kind, flowStage, effectiveSelection, focalNodeId]);

  const activeNodeId: string | null =
    hoveredNodeId !== null && flowStage.flowNodeMap.has(hoveredNodeId)
      ? hoveredNodeId
      : selectedNodeId;

  const trace = useMemo(
    () => computeFlowTrace(activeNodeId, causalGraph),
    [activeNodeId, causalGraph],
  );

  const columnPositionInputs: readonly FlowColumnPositionInput[] = useMemo(
    () =>
      flowStage.columns.map((column) => ({
        index: column.index,
        nodeIds: column.nodes.map((node) => node.id),
      })),
    [flowStage.columns],
  );

  const fallbackGeometry = useMemo(
    () => buildFallbackFlowStage(columnPositionInputs),
    [columnPositionInputs],
  );

  useEffect(() => {
    if (request.kind !== "ready" || isFlowStageEmpty(flowStage)) {
      return;
    }
    const runtime = globalThis as unknown as GlobalViewportRuntime;
    let rafHandle: number | null = null;
    let disposed = false;

    const runMeasure = (): void => {
      if (disposed) {
        return;
      }
      const next = measureDomFlowStage(
        canvasRef.current,
        cardElementsRef.current,
        columnPositionInputs,
      );
      if (next !== null) {
        setMeasuredGeometry((prev) =>
          areFlowStagesEquivalent(prev, next) ? prev : next,
        );
      }
    };

    const scheduleMeasure = (): void => {
      if (typeof runtime.requestAnimationFrame === "function") {
        if (
          rafHandle !== null &&
          typeof runtime.cancelAnimationFrame === "function"
        ) {
          runtime.cancelAnimationFrame(rafHandle);
        }
        rafHandle = runtime.requestAnimationFrame(() => {
          rafHandle = null;
          runMeasure();
        });
      } else {
        runMeasure();
      }
    };

    scheduleMeasure();

    let resizeObserver: {
      observe: (target: unknown) => void;
      disconnect: () => void;
    } | null = null;
    if (typeof runtime.ResizeObserver === "function" && canvasRef.current) {
      resizeObserver = new runtime.ResizeObserver(() => {
        scheduleMeasure();
      });
      resizeObserver.observe(canvasRef.current);
    }

    if (typeof runtime.addEventListener === "function") {
      runtime.addEventListener("resize", scheduleMeasure);
    }

    return () => {
      disposed = true;
      if (
        rafHandle !== null &&
        typeof runtime.cancelAnimationFrame === "function"
      ) {
        runtime.cancelAnimationFrame(rafHandle);
      }
      resizeObserver?.disconnect();
      if (typeof runtime.removeEventListener === "function") {
        runtime.removeEventListener("resize", scheduleMeasure);
      }
    };
  }, [request, flowStage, columnPositionInputs]);

  const stageGeometry = measuredGeometry ?? fallbackGeometry;

  const bezierConnectors = useMemo(
    () => computeStageBezierConnectors(causalGraph.connectors, stageGeometry),
    [causalGraph.connectors, stageGeometry],
  );

  // Paint dimmed/idle Bezier paths beneath active highlighted paths so active traces never sit under grey lines.
  const orderedConnectors = useMemo(() => {
    const background: ComputedBezierConnector[] = [];
    const foreground: ComputedBezierConnector[] = [];
    for (const connector of bezierConnectors) {
      if (resolveConnectorFlowState(connector.key, trace) === "active") {
        foreground.push(connector);
      } else {
        background.push(connector);
      }
    }
    return [...background, ...foreground];
  }, [bezierConnectors, trace]);

  const viewState: LineageViewState =
    request.kind === "loading"
      ? "loading"
      : request.kind === "error"
        ? "error"
        : isFlowStageEmpty(flowStage)
          ? "empty"
          : "ready";

  const handleReload = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  const handleSelectCard = useCallback(
    (nodeId: string) => {
      setSelectionState({
        propAnchor: focalNodeId,
        mode: "selected",
        nodeId,
      });
      onSelectFocalNode(nodeId);
    },
    [focalNodeId, onSelectFocalNode],
  );

  const handleShowAll = useCallback(() => {
    setSelectionState({
      propAnchor: focalNodeId,
      mode: "cleared",
      nodeId: null,
    });
    setHoveredNodeId(null);
    onSelectFocalNode(null);
  }, [focalNodeId, onSelectFocalNode]);

  const handleReadDocument = useCallback(
    (nodeId: string) => {
      const target = loadedNodeMap.get(nodeId);
      const ownerPath = target?.owningWorkspacePath?.trim();
      if (
        target &&
        isForeignLineageNode(target) &&
        ownerPath &&
        typeof onJumpToWorkspace === "function"
      ) {
        onJumpToWorkspace(ownerPath, nodeId);
        return;
      }
      navigation.openAtlas(nodeId);
    },
    [loadedNodeMap, navigation, onJumpToWorkspace],
  );

  const renderForeignChips = (
    localNodeId: string,
    dataAttr: "card" | "impact",
  ): JSX.Element | null => {
    const linkedForeign = foreignLinksByLocalNodeId.get(localNodeId);
    if (!linkedForeign || linkedForeign.length === 0) {
      return null;
    }
    return (
      <div
        className="ww-flow-foreign-chips"
        {...(dataAttr === "card"
          ? { "data-flow-foreign-chips": localNodeId }
          : { "data-flow-impact-foreign-chips": "true" })}
      >
        {linkedForeign.map((foreignNode) => {
          const foreignDisplay = resolveFlowCardDisplay(
            foreignNode,
            effectiveCatalogIndex,
            locale,
          );
          const foreignOwner =
            resolveLineageForeignOwnerLabel(foreignNode) ?? "external vault";
          return (
            <button
              key={foreignNode.id}
              type="button"
              className="ww-flow-foreign-chip"
              data-flow-foreign-chip={foreignNode.id}
              onClick={() => handleReadDocument(foreignNode.id)}
            >
              {`${foreignDisplay.headline} (${foreignOwner} \u2197)`}
            </button>
          );
        })}
      </div>
    );
  };

  const renderCard = (
    node: LineageGraphNode,
    columnId: FlowColumnBucket["id"],
  ): JSX.Element => {
    const display = resolveFlowCardDisplay(node, effectiveCatalogIndex, locale);
    const foreignOwner = resolveLineageForeignOwnerLabel(node);
    const cardState = resolveCardFlowState(node.id, trace);
    const relationRole = resolveRelationRoleFromState(cardState);
    const isSelected = selectedNodeId === node.id;
    const cardClassName =
      cardState === "active"
        ? "ww-flow-card ww-flow-node-focused"
        : cardState === "upstream" || cardState === "downstream"
          ? "ww-flow-card ww-flow-node-connected"
          : "ww-flow-card";

    return (
      <li key={node.id} className="ww-flow-card-item">
        <button
          ref={(el) => registerCardElement(node.id, el)}
          type="button"
          className={cardClassName}
          data-lineage-node={node.id}
          data-flow-card={node.id}
          data-flow-column-id={columnId}
          data-flow-state={cardState}
          data-lineage-relation={relationRole ?? ""}
          aria-pressed={isSelected}
          onMouseEnter={() => setHoveredNodeId(node.id)}
          onMouseLeave={() =>
            setHoveredNodeId((current) => (current === node.id ? null : current))
          }
          onFocus={() => setHoveredNodeId(node.id)}
          onBlur={() =>
            setHoveredNodeId((current) => (current === node.id ? null : current))
          }
          onClick={() => handleSelectCard(node.id)}
          onDoubleClick={() => handleReadDocument(node.id)}
        >
          <span className="ww-flow-card-title">{display.headline}</span>
          <span className="ww-flow-card-meta">
            {node.needsReview ? (
              <span
                className="ww-flow-card-review-dot"
                data-flow-needs-review="true"
                aria-hidden="true"
              />
            ) : null}
            <span className="ww-flow-card-subtitle">
              {display.subtitle}
              {foreignOwner ? ` · ${foreignOwner} ↗` : ""}
            </span>
          </span>
        </button>
        {renderForeignChips(node.id, "card")}
      </li>
    );
  };

  const renderColumn = (column: FlowColumnBucket): JSX.Element => {
    const headingText = translate(FLOW_COLUMN_TITLE_KEYS[column.id]);
    return (
      <section
        key={column.id}
        className="ww-flow-column"
        data-flow-column={column.id}
        data-flow-column-index={column.index}
        aria-label={headingText}
      >
        <header className="ww-flow-column-header">
          <h3 className="ww-flow-column-title">{headingText}</h3>
          <span className="ww-flow-column-count">{column.nodes.length}</span>
        </header>
        {column.nodes.length === 0 ? (
          <p className="ww-flow-column-empty">{translate("columnEmpty")}</p>
        ) : (
          <ul className="ww-flow-card-list">
            {column.nodes.map((node) => renderCard(node, column.id))}
          </ul>
        )}
      </section>
    );
  };

  const renderImpactBar = (): JSX.Element => {
    const activeNode =
      activeNodeId !== null
        ? (flowStage.flowNodeMap.get(activeNodeId) ?? null)
        : null;

    if (!activeNode) {
      return (
        <footer
          className="ww-flow-impact-bar"
          data-flow-impact-bar="true"
          data-flow-impact-node=""
        >
          <p className="ww-flow-idle-prompt">{translate("impactIdlePrompt")}</p>
        </footer>
      );
    }

    const display = resolveFlowCardDisplay(
      activeNode,
      effectiveCatalogIndex,
      locale,
    );
    const foreignOwner = resolveLineageForeignOwnerLabel(activeNode);
    const upstreamCount = trace.upstreamIds.length;
    const downstreamCount = trace.downstreamIds.length;
    const connectionsLabel =
      downstreamCount === 1
        ? translate("impactConnectionsOne", { upstream: upstreamCount })
        : translate("impactConnectionsMany", {
            upstream: upstreamCount,
            downstream: downstreamCount,
          });
    const thesisText =
      display.thesis.length > 0
        ? display.thesis
        : translate("impactThesisFallback");

    return (
      <footer
        className="ww-flow-impact-bar"
        data-flow-impact-bar="true"
        data-flow-impact-node={activeNode.id}
      >
        <div className="ww-flow-impact-main">
          <div className="ww-flow-impact-head">
            <h3
              className="ww-flow-impact-title"
              data-flow-impact-title={activeNode.id}
            >
              {display.fullTitle}
            </h3>
            {foreignOwner ? (
              <span
                className="ww-flow-impact-connections"
                data-flow-impact-origin="true"
              >
                {`${foreignOwner} ↗`}
              </span>
            ) : null}
            <span
              className="ww-flow-impact-connections"
              data-flow-impact-connections="true"
            >
              {connectionsLabel}
            </span>
          </div>
          <p
            className="ww-flow-impact-thesis"
            data-flow-impact-thesis={activeNode.id}
          >
            {thesisText}
          </p>
          {renderForeignChips(activeNode.id, "impact")}
        </div>
        <div className="ww-flow-impact-actions">
          <button
            type="button"
            className="ww-flow-primary-btn"
            data-action="read-document"
            data-lineage-open-atlas={activeNode.id}
            onClick={() => handleReadDocument(activeNode.id)}
          >
            {translate("readDocumentAction")}
          </button>
        </div>
      </footer>
    );
  };

  const renderBody = (): JSX.Element => {
    if (request.kind === "loading") {
      const pendingFocal =
        focalNodeId !== null && focalNodeId !== ""
          ? resolveFocalBarDisplay(
              focalNodeId,
              effectiveCatalogIndex,
              loadedNodeMap,
            )
          : null;

      return (
        <div
          className="ww-lineage-loading"
          role="status"
          data-lineage-loading="true"
        >
          <p className="ww-lineage-hint">{translate("loading")}</p>
          {pendingFocal ? (
            <p className="ww-lineage-hint" data-lineage-focal={focalNodeId ?? ""}>
              <span>
                {translate("loadingFocusedOn", { title: pendingFocal.title })}
              </span>
              {pendingFocal.unresolvedIdFallback !== null ? (
                <span className="ww-lineage-focal-fallback-id">
                  {" "}
                  ({pendingFocal.unresolvedIdFallback})
                </span>
              ) : null}
            </p>
          ) : (
            <p className="ww-lineage-hint">{translate("loadingHint")}</p>
          )}
        </div>
      );
    }

    if (request.kind === "error") {
      const info = describeLineageError(request.error);
      if (info.unimplemented) {
        return (
          <div
            className="ww-lineage-notice"
            data-wikiweb-notice="unimplemented"
            data-error-code={info.code}
            role="status"
          >
            <h3 className="ww-lineage-notice-title">
              {translate("unimplementedTitle")}
            </h3>
            <p className="ww-lineage-hint">{translate("unimplementedBody")}</p>
            <div>
              <button
                type="button"
                className="ww-flow-ghost-btn"
                data-action="retry"
                onClick={handleReload}
              >
                {translate("retry")}
              </button>
            </div>
          </div>
        );
      }

      return (
        <div
          className="ww-lineage-error"
          role="alert"
          data-error-code={info.code}
        >
          <h3 className="ww-lineage-error-title">{translate("errorTitle")}</h3>
          <p className="ww-lineage-error-detail">{info.message}</p>
          <div>
            <button
              type="button"
              className="ww-flow-ghost-btn"
              data-action="retry"
              onClick={handleReload}
            >
              {translate("retry")}
            </button>
          </div>
        </div>
      );
    }

    if (isFlowStageEmpty(flowStage)) {
      return (
        <div className="ww-lineage-empty" data-lineage-empty="true">
          <h3 className="ww-lineage-empty-title">{translate("emptyTitle")}</h3>
          <p className="ww-lineage-hint">{translate("emptyBody")}</p>
        </div>
      );
    }

    return (
      <>
        <div
          className="ww-flow-stage"
          data-flow-stage="true"
          data-flow-active-node={activeNodeId ?? ""}
          data-flow-geometry-source={stageGeometry.source}
        >
          <div className="ww-flow-scroll">
            <div
              ref={(el) => {
                canvasRef.current = el;
              }}
              className="ww-flow-canvas"
              data-flow-canvas="true"
            >
              <svg
                className="ww-flow-svg"
                data-flow-svg="true"
                viewBox={`0 0 ${stageGeometry.width} ${stageGeometry.height}`}
                width={stageGeometry.width}
                height={stageGeometry.height}
                aria-hidden="true"
              >
                {orderedConnectors.map((connector) => {
                  const edgeState = resolveConnectorFlowState(
                    connector.key,
                    trace,
                  );
                  return (
                    <path
                      key={connector.key}
                      className="ww-flow-edge"
                      d={connector.pathD}
                      data-flow-edge={connector.key}
                      data-flow-from={connector.fromId}
                      data-flow-to={connector.toId}
                      data-flow-edge-kind={connector.kind}
                      data-flow-edge-state={edgeState}
                    />
                  );
                })}
                {orderedConnectors
                  .filter(
                    (connector) =>
                      resolveConnectorFlowState(connector.key, trace) ===
                      "active",
                  )
                  .flatMap((connector) => [
                    <circle
                      key={`${connector.key}:start`}
                      className="ww-flow-anchor-dot"
                      cx={connector.x1}
                      cy={connector.y1}
                      r={2.5}
                    />,
                    <circle
                      key={`${connector.key}:end`}
                      className="ww-flow-anchor-dot"
                      cx={connector.x2}
                      cy={connector.y2}
                      r={2.5}
                    />,
                  ])}
              </svg>

              <div className="ww-flow-columns" data-flow-columns="true">
                {flowStage.columns.map((column) => renderColumn(column))}
              </div>
            </div>
          </div>
        </div>

        {renderImpactBar()}
      </>
    );
  };

  return (
    <section
      className="ww-lineage-view"
      data-wikiweb-view="lineage"
      data-wikiweb-state={viewState}
      aria-label={translate("viewTitle")}
    >
      {createElement(
        "style",
        { "data-wikiweb-view-css": "lineage" },
        LINEAGE_VIEW_CSS,
      )}
      <header className="ww-flow-topbar">
        <div className="ww-flow-topbar-copy">
          <h2 className="ww-flow-title">{translate("viewTitle")}</h2>
          <p className="ww-flow-subtitle">{translate("stageHint")}</p>
        </div>
        <div className="ww-flow-topbar-actions">
          {request.kind === "ready" && attentionCount > 0 ? (
            <span
              className="ww-flow-attention-pill"
              data-flow-attention-count={String(attentionCount)}
            >
              <span className="ww-flow-attention-dot" aria-hidden="true" />
              <span>
                {attentionCount === 1
                  ? translate("healthAttentionOne")
                  : translate("healthAttentionMany", { count: attentionCount })}
              </span>
            </span>
          ) : null}
          {request.kind === "ready" && selectedNodeId !== null ? (
            <button
              type="button"
              className="ww-flow-ghost-btn"
              data-action="clear-focal"
              onClick={handleShowAll}
            >
              {translate("showAllAction")}
            </button>
          ) : null}
        </div>
      </header>
      {renderBody()}
    </section>
  );
}

export default LineageView;
