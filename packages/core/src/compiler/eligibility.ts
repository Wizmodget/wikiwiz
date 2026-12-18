/**
 * Stage 1 — hard epistemic filtering and supersession pair discovery (`WOS-11`).
 *
 * Implements `spec-context-compiler-and-metabolism` §1 Stage 1 and the `D003` Compiler
 * Isolation Guarantee:
 *
 * 1. `archived` nodes never enter a pack and are reported in
 *    `diagnostics.excludedArchivedIds`.
 * 2. `superseded` nodes never enter a pack with their body; they are reported in
 *    `diagnostics.excludedSupersededIds`, and a matching successor pair is remembered so the
 *    compiler can emit the exact one-line supersession tombstone once the successor is packed.
 * 3. Caller delivery filters exclude delivery-bearing nodes (`spec`, `strategic-bet`,
 *    `architecture`, or any node that explicitly declares `delivery`). Under
 *    `audiencePosture === "external-claims"` the filter is locked to `delivery === "shipped"`,
 *    which also excludes `exploratory` / `hypothesis` context outright.
 * 4. When the caller opts out of exploratory context, `exploratory` / `hypothesis` nodes are
 *    filtered for every posture.
 *
 * There is no dedicated diagnostics array for posture exclusions in the locked contract, so
 * those IDs are reported through `excludedDeliveryIds` (the honest category: they were
 * excluded by the caller's audience/delivery policy, never archived or superseded).
 */

import type { AudiencePosture } from "../contracts/compiler.js";
import type { DeliveryState, NodeType, WikiNode } from "../contracts/ontology.js";
import { compareCodeUnits, compareNodesByRank } from "./ranking.js";

/** Epistemic statuses that are never human-ratified truth (`D003`). */
export const EXPLORATORY_STATUSES = ["exploratory", "hypothesis"] as const;

/** Node types a `delivery` state is meaningful for (`spec-node-anatomy-and-ontology` §2). */
const DELIVERY_BEARING_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  "spec",
  "strategic-bet",
  "architecture",
]);

/** One active successor candidate for a superseded node. */
export interface SupersessionPair {
  readonly supersededNodeId: string;
  readonly supersedingNodeId: string;
}

export interface EligibilityInput {
  readonly audiencePosture: AudiencePosture;
  /** Caller filter for delivery-bearing nodes (ignored under `external-claims`). */
  readonly allowedDeliveries?: readonly DeliveryState[];
  /** Whether unratified `exploratory` / `hypothesis` context may enter the pack at all. */
  readonly includeExploratory: boolean;
}

export interface EligibilityResult {
  /** Stage-2/3/4 candidate nodes in deterministic canonical (ID-sorted) order. */
  readonly eligible: readonly WikiNode[];
  /** ID-sorted superseded → successor pairs (only successors that passed Stage 1). */
  readonly supersessionCandidates: readonly SupersessionPair[];
  readonly excludedArchivedIds: readonly string[];
  readonly excludedDeliveryIds: readonly string[];
  readonly excludedSupersededIds: readonly string[];
}

function isExploratoryStatus(status: WikiNode["status"]): boolean {
  return status === "exploratory" || status === "hypothesis";
}

/**
 * Delivery policy for one node.
 *
 * - `external-claims`: every delivery-bearing node (including `spec` / `strategic-bet` /
 *   `architecture` without an explicit `delivery`) must be `shipped`; everything else passes.
 * - explicit `allowedDeliveries`: only nodes that actually declare a delivery are filtered
 *   (a `decision` with no `delivery` is not silently dropped by a GTM-style filter).
 */
function isDeliveryExcluded(node: WikiNode, input: EligibilityInput): boolean {
  if (input.audiencePosture === "external-claims") {
    const deliveryBearing = node.delivery !== undefined || DELIVERY_BEARING_TYPES.has(node.type);
    return deliveryBearing && node.delivery !== "shipped";
  }
  if (input.allowedDeliveries === undefined || node.delivery === undefined) {
    return false;
  }
  return !input.allowedDeliveries.includes(node.delivery);
}

function isExploratoryExcluded(node: WikiNode, input: EligibilityInput): boolean {
  if (!isExploratoryStatus(node.status)) {
    return false;
  }
  return input.audiencePosture === "external-claims" || !input.includeExploratory;
}

/**
 * Applies Stage 1 filtering and discovers active supersession pairs.
 *
 * The input node list is expected to be canonical (ID-sorted) already; output order is
 * preserved so downstream stages see the same deterministic source order.
 */
export function evaluateEligibility(
  nodes: readonly WikiNode[],
  input: EligibilityInput,
): EligibilityResult {
  const excludedArchivedIds: string[] = [];
  const excludedDeliveryIds: string[] = [];
  const excludedSupersededIds: string[] = [];
  const eligible: WikiNode[] = [];

  for (const node of nodes) {
    if (node.status === "archived") {
      excludedArchivedIds.push(node.id);
      continue;
    }
    if (node.status === "superseded") {
      excludedSupersededIds.push(node.id);
      continue;
    }
    if (isDeliveryExcluded(node, input) || isExploratoryExcluded(node, input)) {
      excludedDeliveryIds.push(node.id);
      continue;
    }
    eligible.push(node);
  }

  // Superseded nodes cannot themselves be eligible (filtered above); collect every eligible
  // active successor, deterministically ordered by the locked rank tuple.
  const supersessionCandidates: SupersessionPair[] = [];
  for (const node of nodes) {
    if (node.status !== "superseded") {
      continue;
    }
    const successors = eligible
      .filter((candidate) => (candidate.links.supersedes ?? []).includes(node.id))
      .sort(compareNodesByRank);
    const successor = successors[0];
    if (successor !== undefined) {
      supersessionCandidates.push({
        supersededNodeId: node.id,
        supersedingNodeId: successor.id,
      });
    }
  }

  return {
    eligible,
    supersessionCandidates,
    // Diagnostics are content, not incidental traversal order: sort them so a non-canonical
    // snapshot (e.g. a test fixture with shuffled nodes) produces byte-identical diagnostics.
    excludedArchivedIds: [...excludedArchivedIds].sort(compareCodeUnits),
    excludedDeliveryIds: [...excludedDeliveryIds].sort(compareCodeUnits),
    excludedSupersededIds: [...excludedSupersededIds].sort(compareCodeUnits),
  };
}
