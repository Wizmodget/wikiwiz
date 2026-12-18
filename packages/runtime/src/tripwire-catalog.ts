/**
 * Static Turn-1 Tripwire catalog extraction (`D007`, `WOS-46`; scale-invariant `D008`, `WOS-53`).
 *
 * The `agent/pre-step` seam injects exactly one `<= 250`-token Domain Summary tripwire map per
 * canonical vault root (`formatStaticTurn1TripwireMap`, locked by `WOS-51`). That formatter takes
 * **counts + IDs only** and fits them to the token ceiling, so it never reads a document body.
 * This module is the read-only bridge from a canonical `VaultSnapshot` to that input:
 *
 * 1. **Live nodes only** — `superseded` and `archived` nodes are excluded so the map can never
 *    advertise guidance a human already retired.
 * 2. **Landmines** — every live `landmine` node, because each one is a standing trap.
 * 3. **Ratified decisions** — `decision` nodes at `ratified-decision`.
 * 4. **Guarded areas** — per-area guardrail counts collapsed to stable area keys
 *    (`packages/dsh-plugin/**`, `domain:design`, `wiki/**`, …) via
 *    `summarizeGuardrailScopeCounts`, so a 200-node vault still reports **every** governed area
 *    inside the token ceiling with zero silent scope truncation.
 *
 * Determinism: IDs are ID-sorted and de-duplicated and area keys are count/slug sorted, so the
 * same catalog always renders the exact same tripwire text (`mapDigest` stable, 100% KV-cache
 * prefix hit across steps).
 */

import { summarizeGuardrailScopeCounts } from "./prompts.js";
import type { TripwireScopeCountEntry } from "./prompts.js";
import type { ScopeSelector, VaultSnapshot, WikiNode } from "@wikiwiz/core";

/** Read-only guardrail catalog consumed by {@link formatStaticTurn1TripwireMap}. */
export interface WikiWizTripwireCatalog {
  readonly workspaceId: string;
  readonly workspaceName: string;
  /** Live `landmine` node IDs (ID-sorted). */
  readonly landmineIds: readonly string[];
  /** Live `ratified-decision` node IDs (ID-sorted). */
  readonly decisionIds: readonly string[];
  /** Distinct `domain:` scopes carried by the guardrails above (code-unit sorted). */
  readonly governedScopes: readonly ScopeSelector[];
  /** Grouped guardrail counts per governed area/domain (`D008` scale-invariant summary). */
  readonly scopeCounts: readonly TripwireScopeCountEntry[];
  /** Total live guardrails (landmines + ratified decisions) across the vault. */
  readonly totalGuardrailCount: number;
  /** Total live `landmine` nodes across the vault (uncapped, unlike `landmineIds`). */
  readonly totalLandmineCount: number;
  /** Total live `ratified-decision` nodes across the vault (uncapped, unlike `decisionIds`). */
  readonly totalDecisionCount: number;
}

/** Statuses a retired document can carry; neither may appear in a tripwire map. */
const RETIRED_STATUSES: ReadonlySet<WikiNode["status"]> = new Set<WikiNode["status"]>([
  "superseded",
  "archived",
]);

/** Upper bound on IDs handed to the formatter (it still fits them to the token budget). */
const MAX_TRIPWIRE_IDS_PER_KIND = 64 as const;

/** Upper bound on governed scope hints (the formatter truncates further as needed). */
const MAX_GOVERNED_SCOPES = 24 as const;

function isLive(node: WikiNode): boolean {
  return !RETIRED_STATUSES.has(node.status);
}

function sortedUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** Widens a node's locked `ScopeSelector` union into plain strings for scope aggregation. */
function nodeScopesToStrings(scopes: readonly ScopeSelector[]): readonly string[] {
  const widened: string[] = [];
  for (const scope of scopes) {
    if (typeof scope === "string") {
      widened.push(scope);
    }
  }
  return widened;
}

/**
 * Extracts the static tripwire catalog from one canonical snapshot.
 *
 * Pure and deterministic: the same snapshot always produces the same catalog, and the catalog
 * never carries document bodies (IDs, area keys, and counts only).
 */
export function buildWikiWizTripwireCatalog(snapshot: VaultSnapshot): WikiWizTripwireCatalog {
  const landmines: string[] = [];
  const decisions: string[] = [];
  const domains: string[] = [];
  const guardrails: Array<{ readonly scopes: readonly string[]; readonly isLandmine: boolean }> = [];

  for (const node of snapshot.nodes) {
    if (!isLive(node)) {
      continue;
    }
    let isLandmine: boolean;
    if (node.type === "landmine") {
      landmines.push(node.id);
      isLandmine = true;
    } else if (node.type === "decision" && node.status === "ratified-decision") {
      decisions.push(node.id);
      isLandmine = false;
    } else {
      continue;
    }
    guardrails.push({
      scopes: nodeScopesToStrings(node.scopes),
      isLandmine,
    });
    for (const scope of node.scopes) {
      if (typeof scope === "string" && scope.startsWith("domain:")) {
        domains.push(scope);
      }
    }
  }

  const scopeCounts = summarizeGuardrailScopeCounts(guardrails);
  const totalLandmineCount = landmines.length;
  const totalDecisionCount = decisions.length;

  return {
    workspaceId: snapshot.manifest.workspace.id,
    workspaceName: snapshot.manifest.workspace.name,
    landmineIds: sortedUnique(landmines).slice(0, MAX_TRIPWIRE_IDS_PER_KIND),
    decisionIds: sortedUnique(decisions).slice(0, MAX_TRIPWIRE_IDS_PER_KIND),
    governedScopes: sortedUnique(domains).slice(0, MAX_GOVERNED_SCOPES) as readonly ScopeSelector[],
    scopeCounts,
    totalGuardrailCount: totalLandmineCount + totalDecisionCount,
    totalLandmineCount,
    totalDecisionCount,
  };
}
