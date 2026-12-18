/**
 * Deterministic priority ranking for the 4-stage `context.compile` engine (`WOS-11`).
 *
 * The compiler's packing order must be a pure function of the node contents so that two
 * compiles of the same canonical graph at the same `tokenBudget` always produce byte-identical
 * packs. This module locks the exact tie-break tuple promised by
 * `spec-context-compiler-and-metabolism` §1 Stage 2 and Linear `WOS-11`:
 *
 * `(authorityRank, postureTypeRank, inheritedRank, id)`
 *
 * - `authorityRank` — epistemic authority (`ratified-decision` → `active-truth` →
 *   `hypothesis` → `exploratory`), so human-ratified truth always packs ahead of unratified
 *   notes (`D003` Compiler Isolation Guarantee).
 * - `postureTypeRank` — governance posture of the node type: empirical guardrails first
 *   (`landmine`, `killed-approach`, `env-fact`), then choices/specification
 *   (`decision`, `spec`, `architecture`, `non-goal`, `principle`), then everything else.
 * - `inheritedRank` — local product-workspace nodes pack ahead of inherited federated
 *   `org-root` nodes (local truth shadows inherited truth).
 * - `id` — final UTF-16 code-unit tie-break (never `localeCompare`), so ordering is stable
 *   across machines and locales.
 */

import { HUMAN_RATIFIED_STATUSES } from "../contracts/ontology.js";
import type { EpistemicStatus, NodeType } from "../contracts/ontology.js";

/**
 * `authorityRank` values: smaller packs first. `superseded` / `archived` are never eligible
 * (Stage 1 filtering), but they still need a deterministic rank for diagnostics ordering.
 */
const AUTHORITY_RANK: Readonly<Record<EpistemicStatus, number>> = {
  "ratified-decision": 0,
  "active-truth": 1,
  hypothesis: 2,
  exploratory: 3,
  superseded: 4,
  archived: 5,
};

/**
 * `postureTypeRank` values: smaller packs first. Empirical guardrails outrank ordinary
 * prose because forgetting a `landmine` is costlier than skipping a `note`.
 */
const POSTURE_TYPE_RANK: Readonly<Record<NodeType, number>> = {
  landmine: 0,
  "killed-approach": 1,
  "env-fact": 2,
  decision: 3,
  spec: 4,
  architecture: 5,
  "non-goal": 6,
  principle: 7,
  "strategic-bet": 8,
  problem: 9,
  persona: 10,
  evidence: 11,
  metric: 12,
  playbook: 13,
  glossary: 14,
  vision: 15,
  "work-ref": 16,
  note: 17,
};

/** Node types that act as governing guardrails / specifications for the compaction core. */
export const GOVERNING_NODE_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  "landmine",
  "killed-approach",
  "env-fact",
  "decision",
  "spec",
  "architecture",
  "non-goal",
  "principle",
]);

const HUMAN_RATIFIED_STATUS_SET: ReadonlySet<EpistemicStatus> = new Set(HUMAN_RATIFIED_STATUSES);

/** Node fields the deterministic comparator needs. */
export interface RankableNode {
  readonly id: string;
  readonly status: EpistemicStatus;
  readonly type: NodeType;
  readonly provenance: { readonly inherited: boolean };
}

/** UTF-16 code-unit comparison; deterministic across locales (never `localeCompare`). */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Rank of an epistemic status (smaller = higher authority). */
export function authorityRank(status: EpistemicStatus): number {
  return AUTHORITY_RANK[status];
}

/** Rank of a node type's governance posture (smaller = packs earlier). */
export function postureTypeRank(type: NodeType): number {
  return POSTURE_TYPE_RANK[type];
}

/** `0` for local nodes, `1` for inherited federated `org-root` nodes. */
export function inheritedRank(inherited: boolean): number {
  return inherited ? 1 : 0;
}

/** Whether `status` is human-ratified authoritative truth (`D003` §2). */
export function isHumanRatifiedStatus(status: EpistemicStatus): boolean {
  return HUMAN_RATIFIED_STATUS_SET.has(status);
}

/**
 * Deterministic comparator for the locked `(authorityRank, postureTypeRank, inheritedRank, id)`
 * packing order.
 */
export function compareNodesByRank(left: RankableNode, right: RankableNode): number {
  const authorityDelta = authorityRank(left.status) - authorityRank(right.status);
  if (authorityDelta !== 0) {
    return authorityDelta;
  }
  const postureDelta = postureTypeRank(left.type) - postureTypeRank(right.type);
  if (postureDelta !== 0) {
    return postureDelta;
  }
  const inheritedDelta =
    inheritedRank(left.provenance.inherited) - inheritedRank(right.provenance.inherited);
  if (inheritedDelta !== 0) {
    return inheritedDelta;
  }
  return compareCodeUnits(left.id, right.id);
}
