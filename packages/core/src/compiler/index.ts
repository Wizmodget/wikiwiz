/**
 * Public barrel for `@wikiwiz/core/compiler` (`WOS-11`).
 *
 * Exposes the deterministic 4-stage Scope-Bound Context Compiler (`context.compile`), its
 * injected-vault options, and the reusable deterministic primitives (ranking, scope matching,
 * Stage 1 eligibility, section rendering) consumed by `@wikiwiz/cli` and `wikiwiz-dsh-plugin`.
 */

export type {
  ContextCompiler,
  ContextCompilerOptions,
  ContextVaultSource,
} from "./compiler.js";
export { compileContext, createContextCompiler } from "./compiler.js";

export type {
  EligibilityInput,
  EligibilityResult,
  SupersessionPair,
} from "./eligibility.js";
export { evaluateEligibility, EXPLORATORY_STATUSES } from "./eligibility.js";

export {
  authorityRank,
  compareCodeUnits,
  compareNodesByRank,
  GOVERNING_NODE_TYPES,
  inheritedRank,
  isHumanRatifiedStatus,
  postureTypeRank,
} from "./ranking.js";
export type { RankableNode } from "./ranking.js";

export {
  CONTEXT_PACK_SECTION_HEADINGS,
  renderContextPackMarkdown,
} from "./rendering.js";
export type { RenderedSectionInput } from "./rendering.js";

export {
  matchNodeScopes,
  parseScopeSelectors,
  scopeSelectorsMatch,
} from "./scope-matching.js";
