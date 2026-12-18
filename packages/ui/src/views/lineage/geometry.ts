/**
 * Cubic Bezier Connector Geometry & DOM Anchor Measurement (`views/lineage/geometry.ts` — `WOS-29`).
 *
 * Implements:
 * - Deterministic fallback grid coordinates so headless Node `vnode-harness` tests and initial
 *   first-paint frames render complete, non-degenerate cubic Bezier `<path d="M ... C ...">` curves
 *   without requiring a live browser layout engine.
 * - `getBoundingClientRect()` DOM measurement (`measureDomFlowStage`) safe to invoke inside
 *   `useEffect` + `requestAnimationFrame` + `ResizeObserver` across desktop and narrow viewports.
 * - Smooth left-to-right cubic Bezier curves (`M x1 y1 C cx1 cy1, cx2 cy2, x2 y2`) across the 4
 *   `System flow` columns plus gentle margin arcs for same-column causal dependencies.
 */

export type FlowConnectorKind = "causal" | "conflict" | "supersedes";

export interface FlowConnectorSpec {
  readonly key: string;
  readonly fromId: string;
  readonly toId: string;
  readonly kind: FlowConnectorKind;
}

export interface CardAnchorBox {
  readonly nodeId: string;
  readonly columnIndex: number;
  readonly rowIndex: number;
  readonly leftX: number;
  readonly rightX: number;
  readonly centerY: number;
  readonly topY: number;
  readonly height: number;
}

export interface FlowStageGeometry {
  readonly width: number;
  readonly height: number;
  readonly anchors: ReadonlyMap<string, CardAnchorBox>;
  readonly source: "measured" | "fallback";
}

export interface ComputedBezierConnector extends FlowConnectorSpec {
  readonly pathD: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface MeasurableRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface MeasurableElement {
  getBoundingClientRect?: () => MeasurableRect;
}

export interface FlowColumnPositionInput {
  readonly index: number;
  readonly nodeIds: readonly string[];
}

const NOMINAL_STAGE_WIDTH = 1120;
const NOMINAL_COLUMN_COUNT = 4;
export const FLOW_COLUMN_GAP_PX = 56;
const NOMINAL_COLUMN_GAP = FLOW_COLUMN_GAP_PX;
const NOMINAL_COLUMN_WIDTH =
  (NOMINAL_STAGE_WIDTH - NOMINAL_COLUMN_GAP * (NOMINAL_COLUMN_COUNT - 1)) /
  NOMINAL_COLUMN_COUNT;
const NOMINAL_HEADER_OFFSET = 46;
const NOMINAL_CARD_HEIGHT = 60;
const NOMINAL_CARD_GAP = 10;
const NOMINAL_STAGE_BOTTOM_PAD = 16;
const NOMINAL_MIN_STAGE_HEIGHT = 220;

function roundCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Computes deterministic fallback card anchors from `(columnIndex, rowIndex)` when live DOM
 * `getBoundingClientRect()` rects are not yet available (first paint or headless Node tests).
 */
export function buildFallbackFlowStage(
  columns: readonly FlowColumnPositionInput[],
): FlowStageGeometry {
  const anchors = new Map<string, CardAnchorBox>();
  let maxColumnBottom = NOMINAL_MIN_STAGE_HEIGHT;

  for (const column of columns) {
    const colIdx = column.index;
    const leftX = colIdx * (NOMINAL_COLUMN_WIDTH + NOMINAL_COLUMN_GAP);
    const rightX = leftX + NOMINAL_COLUMN_WIDTH;

    column.nodeIds.forEach((nodeId, rowIndex) => {
      const topY =
        NOMINAL_HEADER_OFFSET + rowIndex * (NOMINAL_CARD_HEIGHT + NOMINAL_CARD_GAP);
      const centerY = topY + NOMINAL_CARD_HEIGHT / 2;
      anchors.set(nodeId, {
        nodeId,
        columnIndex: colIdx,
        rowIndex,
        leftX: roundCoord(leftX),
        rightX: roundCoord(rightX),
        centerY: roundCoord(centerY),
        topY: roundCoord(topY),
        height: NOMINAL_CARD_HEIGHT,
      });
      const cardBottom = topY + NOMINAL_CARD_HEIGHT + NOMINAL_STAGE_BOTTOM_PAD;
      if (cardBottom > maxColumnBottom) {
        maxColumnBottom = cardBottom;
      }
    });
  }

  return {
    width: NOMINAL_STAGE_WIDTH,
    height: roundCoord(maxColumnBottom),
    anchors,
    source: "fallback",
  };
}

/**
 * Measures real card anchor coordinates relative to `canvasEl` via `getBoundingClientRect()`.
 * Returns `null` safely in headless Node environments or when elements report zero dimensions.
 */
export function measureDomFlowStage(
  canvasEl: MeasurableElement | null | undefined,
  cardElements: ReadonlyMap<string, MeasurableElement>,
  columns: readonly FlowColumnPositionInput[],
): FlowStageGeometry | null {
  if (!canvasEl || typeof canvasEl.getBoundingClientRect !== "function") {
    return null;
  }
  const canvasRect = canvasEl.getBoundingClientRect();
  if (
    !Number.isFinite(canvasRect.width) ||
    !Number.isFinite(canvasRect.height) ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0
  ) {
    return null;
  }

  const anchors = new Map<string, CardAnchorBox>();

  for (const column of columns) {
    column.nodeIds.forEach((nodeId, rowIndex) => {
      const cardEl = cardElements.get(nodeId);
      if (!cardEl || typeof cardEl.getBoundingClientRect !== "function") {
        return;
      }
      const rect = cardEl.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const leftX = rect.left - canvasRect.left;
      const rightX = rect.right - canvasRect.left;
      const topY = rect.top - canvasRect.top;
      const centerY = topY + rect.height / 2;

      anchors.set(nodeId, {
        nodeId,
        columnIndex: column.index,
        rowIndex,
        leftX: roundCoord(leftX),
        rightX: roundCoord(rightX),
        centerY: roundCoord(centerY),
        topY: roundCoord(topY),
        height: roundCoord(rect.height),
      });
    });
  }

  if (anchors.size === 0) {
    return null;
  }

  return {
    width: roundCoord(canvasRect.width),
    height: roundCoord(canvasRect.height),
    anchors,
    source: "measured",
  };
}

/**
 * Compares two measured flow stages within `0.5px` tolerance to avoid redundant state updates
 * across repeated `ResizeObserver` / `requestAnimationFrame` callbacks.
 */
export function areFlowStagesEquivalent(
  previous: FlowStageGeometry | null,
  next: FlowStageGeometry | null,
): boolean {
  if (previous === next) {
    return true;
  }
  if (!previous || !next) {
    return false;
  }
  if (
    previous.source !== next.source ||
    previous.anchors.size !== next.anchors.size ||
    Math.abs(previous.width - next.width) > 0.5 ||
    Math.abs(previous.height - next.height) > 0.5
  ) {
    return false;
  }
  for (const [nodeId, prevBox] of previous.anchors) {
    const nextBox = next.anchors.get(nodeId);
    if (!nextBox) {
      return false;
    }
    if (
      Math.abs(prevBox.leftX - nextBox.leftX) > 0.5 ||
      Math.abs(prevBox.rightX - nextBox.rightX) > 0.5 ||
      Math.abs(prevBox.centerY - nextBox.centerY) > 0.5
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Builds a smooth SVG cubic Bezier path (`M x1 y1 C cx1 cy1, cx2 cy2, x2 y2`) connecting two
 * card anchors:
 * - Cross-column pairs connect the left-hand card's right edge `(rightX, centerY)` to the
 *   right-hand card's left edge `(leftX, centerY)` with balanced horizontal tangents.
 * - Same-column pairs connect along the outer edge with a calm `18px` C-curve into the gutter.
 */
export function buildCubicBezierConnector(
  spec: FlowConnectorSpec,
  fromAnchor: CardAnchorBox,
  toAnchor: CardAnchorBox,
): ComputedBezierConnector {
  if (fromAnchor.columnIndex === toAnchor.columnIndex) {
    const useLeftGutter = fromAnchor.columnIndex >= NOMINAL_COLUMN_COUNT - 1;
    const x1 = roundCoord(useLeftGutter ? fromAnchor.leftX : fromAnchor.rightX);
    const y1 = roundCoord(fromAnchor.centerY);
    const x2 = roundCoord(useLeftGutter ? toAnchor.leftX : toAnchor.rightX);
    const y2 = roundCoord(toAnchor.centerY);
    const verticalDist = Math.abs(y2 - y1);
    const arcExtent = Math.min(26, Math.max(14, verticalDist * 0.22));
    const signedOffset = useLeftGutter ? -arcExtent : arcExtent;
    const cx1 = roundCoord(x1 + signedOffset);
    const cx2 = roundCoord(x2 + signedOffset);

    return {
      ...spec,
      x1,
      y1,
      x2,
      y2,
      pathD: `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`,
    };
  }

  const leftAnchor =
    fromAnchor.columnIndex < toAnchor.columnIndex ? fromAnchor : toAnchor;
  const rightAnchor =
    fromAnchor.columnIndex < toAnchor.columnIndex ? toAnchor : fromAnchor;

  const x1 = roundCoord(leftAnchor.rightX);
  const y1 = roundCoord(leftAnchor.centerY);
  const x2 = roundCoord(rightAnchor.leftX);
  const y2 = roundCoord(rightAnchor.centerY);

  const horizontalSpan = Math.max(24, Math.abs(x2 - x1));
  const controlDelta = roundCoord(Math.max(28, horizontalSpan * 0.46));
  const cx1 = roundCoord(x1 + controlDelta);
  const cx2 = roundCoord(x2 - controlDelta);

  return {
    ...spec,
    x1,
    y1,
    x2,
    y2,
    pathD: `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`,
  };
}

/**
 * Projects all causal connector specs onto the active `FlowStageGeometry`.
 */
export function computeStageBezierConnectors(
  specs: readonly FlowConnectorSpec[],
  stage: FlowStageGeometry,
): readonly ComputedBezierConnector[] {
  const connectors: ComputedBezierConnector[] = [];
  for (const spec of specs) {
    const fromAnchor = stage.anchors.get(spec.fromId);
    const toAnchor = stage.anchors.get(spec.toId);
    if (!fromAnchor || !toAnchor) {
      continue;
    }
    connectors.push(buildCubicBezierConnector(spec, fromAnchor, toAnchor));
  }
  return connectors;
}
