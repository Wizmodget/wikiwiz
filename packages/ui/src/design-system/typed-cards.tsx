/**
 * Deterministic Type-Aware Visual Cards (`OpenUI` Principle — `WOS-21`).
 *
 * Reusable structured domain components shared across Overview, Library, Review Queue, and Causal Map:
 * - `CertificationBadge` & `DeliveryBadge` (plain-English semantic badges)
 * - `SupersessionBanner` (prominent deprecation banner linking to the active replacement decision)
 * - `GuardrailBanner` (distinct callout header for `landmine`, `killed-approach`, and `non-goal`)
 * - `InvariantsSpecTable` (clean 2-column specification table for locked invariants)
 */

import type { JSX } from "react";
import type {
  DeliveryState,
  EpistemicStatus,
  NodeInvariants,
  NodeType,
} from "../contracts.js";
import type { NodeTitleIndex } from "../contracts.js";
import {
  type BadgeTone,
  describeCertification,
  describeDelivery,
  formatInvariantValue,
  humanizeInvariantKey,
  resolveNodeTitle,
} from "./human-labels.js";

export function toneClassName(tone: BadgeTone): string {
  return `ww-ds-badge ww-ds-tone-${tone}`;
}

export interface CertificationBadgeProps {
  readonly status: EpistemicStatus;
  readonly dataBadge?: string;
}

export function CertificationBadge({ status, dataBadge }: CertificationBadgeProps): JSX.Element {
  const desc = describeCertification(status);
  return (
    <span
      className={toneClassName(desc.tone)}
      title={desc.description}
      {...(dataBadge ? { "data-atlas-badge": dataBadge } : {})}
    >
      {desc.label}
    </span>
  );
}

export interface DeliveryBadgeProps {
  readonly delivery?: DeliveryState;
  readonly dataBadge?: string;
}

export function DeliveryBadge({ delivery, dataBadge }: DeliveryBadgeProps): JSX.Element | null {
  const desc = describeDelivery(delivery);
  if (!desc) {
    return null;
  }
  return (
    <span
      className={toneClassName(desc.tone)}
      title={desc.description}
      {...(dataBadge ? { "data-atlas-badge": dataBadge } : {})}
    >
      {desc.label}
    </span>
  );
}

export interface SupersessionBannerProps {
  readonly supersededByIds: readonly string[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly onSelectNode?: (nodeId: string) => void;
}

export function SupersessionBanner({
  supersededByIds,
  catalogIndex,
  onSelectNode,
}: SupersessionBannerProps): JSX.Element {
  return (
    <div className="ww-ds-callout ww-ds-callout-caution" role="note" data-callout="superseded">
      <div className="ww-ds-callout-title">Superseded ruling · kept for historical context</div>
      <div className="ww-ds-callout-body">
        {supersededByIds.length > 0 ? (
          <>
            <span>Active replacement: </span>
            {supersededByIds.map((id, idx) => (
              <span key={id}>
                {idx > 0 ? ", " : null}
                {onSelectNode ? (
                  <button
                    type="button"
                    className="ww-wikilink-ref"
                    onClick={() => onSelectNode(id)}
                  >
                    {resolveNodeTitle(id, catalogIndex)}
                  </button>
                ) : (
                  <strong>{resolveNodeTitle(id, catalogIndex)}</strong>
                )}
              </span>
            ))}
          </>
        ) : (
          <span>This document is no longer compiled into active agent guardrails.</span>
        )}
      </div>
    </div>
  );
}

export interface GuardrailBannerProps {
  readonly type: NodeType;
}

export function GuardrailBanner({ type }: GuardrailBannerProps): JSX.Element | null {
  if (type === "landmine") {
    return (
      <div className="ww-ds-callout ww-ds-callout-caution" role="note" data-callout="landmine">
        <div className="ww-ds-callout-title">Known pitfall</div>
        <div className="ww-ds-callout-body">
          A verified quirk or trap that AI tools automatically see before editing matching files.
        </div>
      </div>
    );
  }
  if (type === "killed-approach") {
    return (
      <div className="ww-ds-callout ww-ds-callout-danger" role="note" data-callout="killed-approach">
        <div className="ww-ds-callout-title">Ruled-out approach · already tested</div>
        <div className="ww-ds-callout-body">
          An idea that was tried and rejected, saved here so future sessions do not repeat a known dead end.
        </div>
      </div>
    );
  }
  if (type === "non-goal") {
    return (
      <div className="ww-ds-callout ww-ds-callout-muted" role="note" data-callout="non-goal">
        <div className="ww-ds-callout-title">Out of scope for now</div>
        <div className="ww-ds-callout-body">
          An intentional boundary to keep the current release focused. Eligible for review later.
        </div>
      </div>
    );
  }
  return null;
}

export interface InvariantsSpecTableProps {
  readonly invariants: NodeInvariants;
  readonly compact?: boolean;
}

export function InvariantsSpecTable({
  invariants,
  compact = false,
}: InvariantsSpecTableProps): JSX.Element | null {
  const keys = Object.keys(invariants).sort();
  if (keys.length === 0) {
    return null;
  }
  return (
    <div
      className={compact ? "ww-ds-spec-card ww-ds-spec-card-compact" : "ww-ds-spec-card"}
      data-invariants-table="true"
    >
      <div className="ww-ds-spec-card-head">Locked parameters & invariants</div>
      <dl className="ww-ds-spec-dl">
        {keys.map((key) => (
          <div key={key} className="ww-ds-spec-row">
            <dt className="ww-ds-spec-dt">{humanizeInvariantKey(key)}</dt>
            <dd className="ww-ds-spec-dd">{formatInvariantValue(invariants[key])}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
