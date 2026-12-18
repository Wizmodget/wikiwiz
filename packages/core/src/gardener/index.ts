/**
 * Public barrel for `@wikiwiz/core/gardener` (`WOS-19`, `Cut 3` Speed 2).
 *
 * Exposes the Weekly `Frontier` Epistemic Gardener and its three deterministic passes:
 *
 * - `drift-audit.js`     — Pass 1: spec-to-reality & `delivery` drift sweep (6 drift kinds)
 * - `formalization.js`   — Pass 2: Context Miss / `exploratory` note clustering
 * - `meta-learning.js`   — Pass 3: Ratification Inbox feedback -> playbook self-tuning
 * - `weekly-gardener.js` — Pass 4: orchestration, quarantine, run receipt, watermark
 *
 * The package-level `packages/core/src/index.ts` barrel is owned by the downstream `WOS-20`
 * wiring ticket and is intentionally untouched here.
 */

export {
  createWeeklyGardener,
  runWeeklyGarden,
  AUTOMATED_PRODUCER_IDS,
  WEEKLY_GARDENER_CADENCE,
} from "./weekly-gardener.js";
export type { WeeklyGardener, WeeklyGardenerDeps } from "./weekly-gardener.js";

export {
  DRIFT_DISPOSITIONS,
  auditDrift,
  buildPromotedNoteArchiveProposal,
  detectPromotedExploratoryNotes,
} from "./drift-audit.js";

export { clusterFormalization } from "./formalization.js";

export { analyzeMetaLearning, summarizeProducerReviews } from "./meta-learning.js";

export {
  createGardenerGraph,
  DEFAULT_FORMALIZATION_CLUSTER_THRESHOLD,
  DEFAULT_GARDENER_WINDOW_MS,
  DEFAULT_HYPOTHESIS_CHALLENGE_THRESHOLD,
  DEFAULT_PLAYBOOK_EDIT_DISTANCE_THRESHOLD_CHARS,
  DEFAULT_PLAYBOOK_REJECTION_RATE_THRESHOLD,
  GARDENER_MODEL_TIER,
  GARDENER_PRODUCER_ID,
} from "./internal.js";
export type {
  DriftAuditInput,
  DriftAuditResult,
  FormalizationInput,
  FormalizationResult,
  GardenerGraph,
  MetaLearningInput,
  WorkRefResolution,
} from "./internal.js";
