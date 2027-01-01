/**
 * Host-Neutral Multi-Harness Contracts for `@wikiwiz/runtime` (`D012`, `D013`, `WOS-86`).
 *
 * Locked upstream by `WOS-86` (`[Frontier]`) so downstream Sprint 10 packages
 * (`@wikiwiz/runtime`, `@wikiwiz/ui`, `@wikiwiz/mcp`, `@wikiwiz/vscode`, `@wikiwiz/cli`,
 * and `wikiwiz-dsh-plugin`) share exact RPC wire envelopes, LLM adapter contracts,
 * 7 canonical tool schemas, and cross-harness `PreToolUse` guardrail shapes with
 * zero vendor/host coupling.
 *
 * Browser-bundle & purity invariants (`D013`):
 * - Zero `node:*` runtime imports (safe for `@wikiwiz/ui` and browser bundles).
 * - Zero host-specific SDK references or host home-directory assumptions.
 */

import type {
  AudiencePosture,
  CompilationStageId,
  CompiledNodeEntry,
  CompiledNodeMatchReason,
  ContextCompileRequest,
  ContextPack,
  ContextPackBudgetSummary,
  ContextPackDiagnostics,
  ContextPackSection,
  ContextPackSectionId,
  CrossVaultProvenance,
  PriorityBand,
  SupersessionTombstone,
} from "@wikiwiz/core/contracts/compiler.js";
import {
  AMBIENT_SIGNAL_META_KEY_PREFIX,
  AMBIENT_SIGNAL_PROMOTION_THRESHOLD,
  CODE_OVER_DOC_FRICTION_THRESHOLD,
  DISTILLATION_BATCH_MAX_CHARS,
  LANDMINE_FRICTION_META_KEY_PREFIX,
  MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
  SEMANTIC_CONTRADICTION_SEVERITIES,
  SWEEP_JOURNAL_MAX_ENTRIES,
  SWEEP_JOURNAL_META_KEY_PREFIX,
  SWEEP_LEASE_DEFAULT_TTL_MS,
  SWEEP_LEASE_META_KEY_PREFIX,
  SYMBOL_STALENESS_CHANGE_KINDS,
  SYMBOL_STALENESS_MATCH_KINDS,
  TOOL_TRANSITION_EXCERPT_MAX_CHARS,
  TOOL_TRANSITION_OUTCOMES,
  VAULT_ENTROPY_AMENDMENT_CHAIN_THRESHOLD,
  VAULT_ENTROPY_FINDING_KINDS,
  VAULT_ENTROPY_MICRO_LANDMINE_CLUSTER_THRESHOLD,
  formatAmbientSignalMetaKey,
  formatLandmineFrictionMetaKey,
  formatSweepJournalMetaKey,
  formatSweepLeaseMetaKey,
  isToolTransitionOutcome,
} from "@wikiwiz/core/contracts/metabolism.js";
import type {
  AmbientSignalRecord,
  CanonicalSessionTurn,
  DailyHarvestReport,
  DiscoveredSessionArtifact,
  DshHumanMessageExcerpt,
  DshSessionTrajectorySummary,
  IncrementalSessionSlice,
  LandmineFrictionRecord,
  MetabolismCadence,
  MetabolismRunRecord,
  MetabolismRunStatus,
  MetabolismWatermarkRecord,
  PromotedNoteCandidate,
  PromotedNoteMatchReason,
  SemanticContradictionFinding,
  SemanticContradictionSeverity,
  SessionCaptureCheckpointInput,
  SessionCaptureCheckpointRecord,
  SessionDiscoveryOptions,
  SessionGuardrailCoverageInput,
  SessionGuardrailCoverageRecord,
  SessionTranscriptAdapter,
  SessionWatermarkCursor,
  SessionWatermarkCursorInput,
  SweepJournalEntry,
  SweepJournalRecord,
  SweepJournalSkippedItem,
  SweepLeaseRecord,
  SweeperCorpusFinding,
  SweeperCorpusFindingKind,
  SymbolStalenessChangeKind,
  SymbolStalenessFinding,
  SymbolStalenessMatchKind,
  ToolTransitionOutcome,
  ToolTransitionReceipt,
  TranscriptHarnessId,
  VaultEntropyFinding,
  VaultEntropyFindingKind,
  VaultEntropyMetrics,
  VaultEntropyReport,
} from "@wikiwiz/core/contracts/metabolism.js";
import {
  DELIVERY_STATES,
  EPISTEMIC_STATUSES,
  NODE_TYPES,
  RESOLUTION_TIERS,
} from "@wikiwiz/core/contracts/ontology.js";
import type {
  AlwaysInboxHardFloorReason,
  ApprovalCategory,
  ApprovalCategoryAction,
  ApprovalPreset,
  ApprovalSettingsConfig,
  DeliveryState,
  EpistemicStatus,
  GovernanceZone,
  InRepoHistoryMode,
  LinkVerb,
  NodeInvariants,
  NodeLayer,
  NodeOriginKind,
  NodeType,
  ResolutionTier,
  RoutingTier,
  ScopeSelector,
  StorageMode,
  SyncHealthState,
  VaultRole,
  WikiNode,
  WorkspaceBackupConfig,
  WorkspaceBoundaryMode,
  WorkspaceConnectionEdge,
  WorkspacePlanningConfig,
  WorkspaceStorageConfig,
} from "@wikiwiz/core/contracts/ontology.js";
import {
  PROPOSAL_OPERATIONS,
  PROPOSAL_PRODUCER_TIERS,
  PROVENANCE_REF_KINDS,
} from "@wikiwiz/core/contracts/proposals.js";
import type {
  ContextMissRecord,
  MarkdownConflictSection,
  ProposalAncestorSource,
  ProposalBaseFreshness,
  ProposalBriefV2,
  ProposalDirectApproveReceipt,
  ProposalProducerTier,
  ProposalRebaseStatus,
  ProposalReviewDecision,
  ProposalReviewInput,
  ProposalReviewResolution,
  ProposalReviewTelemetryEvent,
  ProposalStatus,
  ProposalSubmission,
  ProposalUndoReceipt,
  ProvenanceRef,
  StagedProposalRecord,
} from "@wikiwiz/core/contracts/proposals.js";
import {
  MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
  SEARCH_AUTHORITY_MULTIPLIERS,
  SEARCH_FIELD_WEIGHTS,
  SEARCH_INBOUND_HUB_BONUS_CAP,
} from "@wikiwiz/core/contracts/storage.js";
import type {
  FtsSearchHit,
  FtsSearchQuery,
  GlossaryAliasEntry,
  GlossarySynonymMap,
  GraphEdgeRecord,
  IndexRebuildOptions,
  IndexRebuildSummary,
  ListRecentChangesOptions,
  NodeDigestRecord,
  NodeScopeRecord,
  RecentChangeOrigin,
  RecentChangeReceipt,
  RecentChangesStore,
  RecordRecentChangeInput,
  SearchTombstoneNotice,
  SidecarName,
  WikilinkRecord,
} from "@wikiwiz/core/contracts/storage.js";

// Re-export browser-safe runtime constants & type guards from `@wikiwiz/core/contracts`
export * from "@wikiwiz/core/contracts/ontology.js";
export * from "@wikiwiz/core/contracts/proposals.js";
export * from "@wikiwiz/core/contracts/validation.js";

// Re-export browser-safe Sprint 19 search, distillation, sweeper & audit constants from `storage.js` / `metabolism.js`
export {
  AMBIENT_SIGNAL_META_KEY_PREFIX,
  AMBIENT_SIGNAL_PROMOTION_THRESHOLD,
  CODE_OVER_DOC_FRICTION_THRESHOLD,
  DISTILLATION_BATCH_MAX_CHARS,
  LANDMINE_FRICTION_META_KEY_PREFIX,
  MAX_GLOSSARY_SYNONYM_EXPANSION_PER_TOKEN,
  MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
  SEARCH_AUTHORITY_MULTIPLIERS,
  SEARCH_FIELD_WEIGHTS,
  SEARCH_INBOUND_HUB_BONUS_CAP,
  SEMANTIC_CONTRADICTION_SEVERITIES,
  SWEEP_JOURNAL_MAX_ENTRIES,
  SWEEP_JOURNAL_META_KEY_PREFIX,
  SWEEP_LEASE_DEFAULT_TTL_MS,
  SWEEP_LEASE_META_KEY_PREFIX,
  SYMBOL_STALENESS_CHANGE_KINDS,
  SYMBOL_STALENESS_MATCH_KINDS,
  TOOL_TRANSITION_EXCERPT_MAX_CHARS,
  TOOL_TRANSITION_OUTCOMES,
  VAULT_ENTROPY_AMENDMENT_CHAIN_THRESHOLD,
  VAULT_ENTROPY_FINDING_KINDS,
  VAULT_ENTROPY_MICRO_LANDMINE_CLUSTER_THRESHOLD,
  formatAmbientSignalMetaKey,
  formatLandmineFrictionMetaKey,
  formatSweepJournalMetaKey,
  formatSweepLeaseMetaKey,
  isToolTransitionOutcome,
};

// Re-export pure types from `compiler.js`, `storage.js` & `metabolism.js` (avoiding `node:buffer` in browser bundles)
export type {
  AmbientSignalRecord,
  AudiencePosture,
  CanonicalSessionTurn,
  CompilationStageId,
  CompiledNodeEntry,
  CompiledNodeMatchReason,
  ContextCompileRequest,
  ContextPack,
  ContextPackBudgetSummary,
  ContextPackDiagnostics,
  ContextPackSection,
  ContextPackSectionId,
  CrossVaultProvenance,
  DailyHarvestReport,
  DiscoveredSessionArtifact,
  DshHumanMessageExcerpt,
  DshSessionTrajectorySummary,
  FtsSearchHit,
  FtsSearchQuery,
  GlossaryAliasEntry,
  GlossarySynonymMap,
  GraphEdgeRecord,
  IncrementalSessionSlice,
  IndexRebuildOptions,
  IndexRebuildSummary,
  LandmineFrictionRecord,
  ListRecentChangesOptions,
  MetabolismCadence,
  MetabolismRunRecord,
  MetabolismRunStatus,
  MetabolismWatermarkRecord,
  NodeDigestRecord,
  NodeScopeRecord,
  PriorityBand,
  PromotedNoteCandidate,
  PromotedNoteMatchReason,
  ProposalReviewDecision,
  RecentChangeOrigin,
  RecentChangeReceipt,
  RecentChangesStore,
  RecordRecentChangeInput,
  SearchTombstoneNotice,
  SemanticContradictionFinding,
  SemanticContradictionSeverity,
  SessionCaptureCheckpointInput,
  SessionCaptureCheckpointRecord,
  SessionDiscoveryOptions,
  SessionGuardrailCoverageInput,
  SessionGuardrailCoverageRecord,
  SessionTranscriptAdapter,
  SessionWatermarkCursor,
  SessionWatermarkCursorInput,
  SidecarName,
  SupersessionTombstone,
  SweepJournalEntry,
  SweepJournalRecord,
  SweepJournalSkippedItem,
  SweepLeaseRecord,
  SweeperCorpusFinding,
  SweeperCorpusFindingKind,
  SymbolStalenessChangeKind,
  SymbolStalenessFinding,
  SymbolStalenessMatchKind,
  ToolTransitionOutcome,
  ToolTransitionReceipt,
  TranscriptHarnessId,
  VaultEntropyFinding,
  VaultEntropyFindingKind,
  VaultEntropyMetrics,
  VaultEntropyReport,
  WikilinkRecord,
};

// ============================================================================
// Host-Neutral Localization, Token Estimation & Tool Output Pruner Budgets
// ============================================================================

export type WikiWizLocaleDictionary = Readonly<Record<string, unknown>>;
export type WikiWizTranslateParams = Readonly<Record<string, string | number>>;
export type WikiWizTranslateFn = (key: string, params?: WikiWizTranslateParams) => string;

export const WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS = 8192 as const;
export const WIKIWIZ_TOOL_PRUNER_HEAD_CHARS = 4096 as const;
export const WIKIWIZ_TOOL_PRUNER_TAIL_CHARS = 1024 as const;
export const WIKIWIZ_SKILL_MAX_CHARS = 7500 as const;
export const WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS = 8000 as const;

export interface ToolPrunerBudgetReport {
  readonly renderedChars: number;
  readonly thresholdChars: typeof WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS;
  readonly headChars: typeof WIKIWIZ_TOOL_PRUNER_HEAD_CHARS;
  readonly tailChars: typeof WIKIWIZ_TOOL_PRUNER_TAIL_CHARS;
  readonly headroomChars: number;
  readonly exceedsThreshold: boolean;
}

export function measureToolPrunerBudget(renderedText: string): ToolPrunerBudgetReport {
  const renderedChars = renderedText.length;
  return {
    renderedChars,
    thresholdChars: WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
    headChars: WIKIWIZ_TOOL_PRUNER_HEAD_CHARS,
    tailChars: WIKIWIZ_TOOL_PRUNER_TAIL_CHARS,
    headroomChars: WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS - renderedChars,
    exceedsThreshold: renderedChars > WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  };
}

export const AUDIENCE_POSTURE_VALUES: readonly AudiencePosture[] = [
  "builder",
  "critic",
  "external-claims",
] as const;

export const DEFAULT_CONTEXT_TOKEN_BUDGET = 6000 as const;

const sharedUtf8Encoder = new TextEncoder();

/**
 * Browser- and Node-safe deterministic UTF-8 token estimator (`ceil(utf8Bytes / 4)`),
 * matching `@wikiwiz/core`'s `estimateTokens` (`utf8-byte-ceil4-v1`) byte-for-byte without `node:buffer`.
 */
export function estimateUtf8Tokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(sharedUtf8Encoder.encode(text).byteLength / 4);
}

// ============================================================================
// Portable JSON Schema Subset & Author Parameter Compiler
// ============================================================================

export type WikiWizJsonSchemaTypeName =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "null"
  | "array"
  | "object";

export interface WikiWizJsonSchemaNode {
  readonly type?: WikiWizJsonSchemaTypeName;
  readonly description?: string;
  readonly title?: string;
  readonly default?: unknown;
  readonly examples?: readonly unknown[];
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly const?: string | number | boolean | null;
  readonly oneOf?: readonly WikiWizJsonSchemaNode[];
  readonly items?: WikiWizJsonSchemaNode;
  readonly properties?: Readonly<Record<string, WikiWizJsonSchemaNode>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface WikiWizAuthorParameterProperty
  extends Omit<WikiWizJsonSchemaNode, "required" | "properties"> {
  readonly required?: true;
  readonly properties?: Readonly<Record<string, WikiWizAuthorParameterProperty>>;
}

export type WikiWizAuthorParameterMap = Readonly<Record<string, WikiWizAuthorParameterProperty>>;

const SCHEMA_CONSTRAINT_KEYWORDS: ReadonlySet<string> = new Set([
  "type",
  "oneOf",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
]);

const SCHEMA_ANNOTATION_KEYWORDS: ReadonlySet<string> = new Set([
  "description",
  "title",
  "default",
  "examples",
]);

const SCHEMA_TYPES: ReadonlySet<string> = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

const ONE_OF_SIBLING_KEYWORDS = [
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
] as const;

function compileAuthorProperty(
  prop: WikiWizAuthorParameterProperty,
  pathLabel: string,
): WikiWizJsonSchemaNode {
  if ("required" in prop && prop.required !== undefined && prop.required !== true) {
    throw new Error(`${pathLabel}.required must be true when present (omit for optional fields)`);
  }
  const { required: _omitRequired, properties: nestedProps, ...rest } = prop;
  if (rest.type === "object" && nestedProps !== undefined) {
    const compiledNested = compileWikiWizParameterMap(nestedProps, pathLabel);
    return {
      ...rest,
      properties: compiledNested.properties,
      ...(compiledNested.required !== undefined ? { required: compiledNested.required } : {}),
      additionalProperties: rest.additionalProperties ?? false,
    };
  }
  return rest;
}

export function compileWikiWizParameterMap(
  paramMap: WikiWizAuthorParameterMap,
  rootPath = "parameters",
): WikiWizJsonSchemaNode {
  const properties: Record<string, WikiWizJsonSchemaNode> = {};
  const requiredKeys: string[] = [];

  for (const [key, spec] of Object.entries(paramMap)) {
    const pathLabel = `${rootPath}.${key}`;
    if ("required" in spec && spec.required !== undefined && spec.required !== true) {
      throw new Error(`${pathLabel}.required must be true when present (omit for optional fields)`);
    }
    if (spec.required === true) {
      requiredKeys.push(key);
    }
    properties[key] = compileAuthorProperty(spec, pathLabel);
  }

  return {
    type: "object",
    properties,
    ...(requiredKeys.length > 0 ? { required: requiredKeys } : {}),
    additionalProperties: false,
  };
}

export function assertSupportedWikiWizJsonSchema(
  schema: unknown,
  rootPath = "schema",
): asserts schema is WikiWizJsonSchemaNode {
  const violations: string[] = [];
  const seen = new Set<object>();

  const walk = (node: unknown, pathLabel: string): void => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) {
      violations.push(`${pathLabel} must be a schema object`);
      return;
    }
    if (seen.has(node)) {
      violations.push(`${pathLabel} is circular`);
      return;
    }
    seen.add(node);
    try {
      const record = node as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (!SCHEMA_CONSTRAINT_KEYWORDS.has(key) && !SCHEMA_ANNOTATION_KEYWORDS.has(key)) {
          violations.push(
            `${pathLabel}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`,
          );
        }
      }
      if ("description" in record && typeof record.description !== "string") {
        violations.push(`${pathLabel}.description must be a string`);
      }
      if ("title" in record && typeof record.title !== "string") {
        violations.push(`${pathLabel}.title must be a string`);
      }

      const hasType = "type" in record && record.type !== undefined;
      const hasOneOf = "oneOf" in record && record.oneOf !== undefined;
      if (hasType && hasOneOf) {
        violations.push(`${pathLabel} cannot declare both type and oneOf`);
        return;
      }
      if (!hasType && !hasOneOf) {
        for (const key of ONE_OF_SIBLING_KEYWORDS) {
          if (key in record && record[key] !== undefined) {
            violations.push(`${pathLabel}.${key} requires type or oneOf`);
          }
        }
        return;
      }
      if (hasOneOf) {
        for (const key of ONE_OF_SIBLING_KEYWORDS) {
          if (key in record && record[key] !== undefined) {
            violations.push(`${pathLabel}.${key} is not supported beside oneOf`);
          }
        }
        if (!Array.isArray(record.oneOf) || record.oneOf.length < 2) {
          violations.push(`${pathLabel}.oneOf must be an array of at least two schemas`);
          return;
        }
        record.oneOf.forEach((branch, index) => walk(branch, `${pathLabel}.oneOf[${index}]`));
        return;
      }

      const schemaType = record.type;
      if (typeof schemaType !== "string" || !SCHEMA_TYPES.has(schemaType)) {
        violations.push(`${pathLabel}.type must be a supported scalar/array/object type string`);
        return;
      }
      if (schemaType === "object") {
        if (
          "additionalProperties" in record &&
          record.additionalProperties !== undefined &&
          typeof record.additionalProperties !== "boolean"
        ) {
          violations.push(`${pathLabel}.additionalProperties must be a boolean`);
        }
        const props = record.properties;
        if ("properties" in record && props !== undefined) {
          if (typeof props !== "object" || props === null || Array.isArray(props)) {
            violations.push(`${pathLabel}.properties must be an object of schemas`);
          } else {
            for (const [key, child] of Object.entries(props as Record<string, unknown>)) {
              walk(child, `${pathLabel}.properties.${key}`);
            }
          }
        }
        if ("required" in record && record.required !== undefined) {
          if (
            !Array.isArray(record.required) ||
            record.required.some((entry) => typeof entry !== "string")
          ) {
            violations.push(`${pathLabel}.required must be an array of strings`);
          } else {
            const declared =
              typeof props === "object" && props !== null && !Array.isArray(props)
                ? (props as Record<string, unknown>)
                : {};
            for (const reqKey of record.required as string[]) {
              if (!Object.prototype.hasOwnProperty.call(declared, reqKey)) {
                violations.push(
                  `${pathLabel}.required names "${reqKey}" which is not in properties`,
                );
              }
            }
          }
        }
      } else if (schemaType === "array") {
        if ("items" in record && record.items !== undefined) {
          walk(record.items, `${pathLabel}.items`);
        }
      }
    } finally {
      seen.delete(node);
    }
  };

  walk(schema, rootPath);
  if (violations.length > 0) {
    throw new Error(`unsupported JSON schema: ${violations.join("; ")}`);
  }
}

// ============================================================================
// Pluggable Host-Neutral LLM Adapter (`WikiWizLlmAdapter` / `WikiWizLlmRoute`)
// ============================================================================

export interface BuiltLlmPrompt {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly purpose: string;
}

export interface WikiWizLlmRoute {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

export interface WikiWizLlmCompleteOptions {
  readonly route?: Readonly<WikiWizLlmRoute> | undefined;
  readonly signal?: AbortSignal;
}

export interface WikiWizAiModelSelection {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

export interface WikiWizAiModelOption {
  readonly provider: string;
  readonly providerName: string;
  readonly model: string;
  readonly modelName: string;
  readonly description?: string;
}

/**
 * Host-neutral LLM adapter implemented by DSH (`ctx.llm`), Code-OSS (`vscode.lm`),
 * or `createNoopLlmAdapter()` when running offline/headless.
 */
export interface WikiWizLlmAdapter {
  /** `true` when a language-model provider is available in the current host. */
  isAvailable(): boolean;
  /** Resolves a usable `(provider, model)` route, or `null` when no route is active. */
  resolveRoute(
    preferred?: Readonly<WikiWizAiModelSelection> | undefined,
  ): Promise<WikiWizLlmRoute | null>;
  /** Streams one `BuiltLlmPrompt` to completion; returns `null` when offline, failed, or empty. */
  complete(prompt: BuiltLlmPrompt, options?: WikiWizLlmCompleteOptions): Promise<string | null>;
  /** Optional model catalog hook surfaced in `ai.settings.get`. */
  listModels?(): Promise<readonly WikiWizAiModelOption[]>;
}

/** Deterministic offline/no-op LLM adapter that always degrades to rule/passage mode. */
export function createNoopLlmAdapter(): WikiWizLlmAdapter {
  return {
    isAvailable: () => false,
    resolveRoute: async () => null,
    complete: async () => null,
    listModels: async () => [],
  };
}

// ============================================================================
// Shared Workspace, Silo, Collection & RPC Method Contracts (`WikiWizRpcMethodMap`)
// ============================================================================

export const WIKIWEB_SCOPE_MODES = ["unified-wizos", "workspace"] as const;
export type WikiWebScopeMode = (typeof WIKIWEB_SCOPE_MODES)[number];

export const UNCOMMITTED_WIKI_FILE_CATEGORIES = [
  "ratified-or-edited",
  "exploratory-note",
] as const;

export type UncommittedWikiFileCategory = (typeof UNCOMMITTED_WIKI_FILE_CATEGORIES)[number];

export interface UncommittedWikiFile {
  /** Workspace-relative POSIX path under `<nodesDir>/` (e.g. `"wiki/decisions/D015.md"`). */
  readonly relativePath: string;
  /** Two-character `git status --porcelain` code (`" M"`, `"??"`, `"A "`, etc.). */
  readonly gitStatus: string;
  /** Distinguishes ratified/edited canonical docs from autonomous `exploratory` notes (`D015`). */
  readonly category: UncommittedWikiFileCategory;
  /** Parsed node ID when readable from frontmatter (`null` for deleted or unparseable files). */
  readonly nodeId?: string | null;
  /** Parsed node type when readable from frontmatter. */
  readonly nodeType?: NodeType | null;
  /** Parsed epistemic status when readable from frontmatter. */
  readonly epistemicStatus?: EpistemicStatus | null;
}

export interface WorkspaceSummary {
  readonly workspaceId: string;
  readonly name: string;
  readonly role: VaultRole;
  readonly workspacePath: string;
  readonly canonicalRef: string;
  readonly commitSha: string | null;
  readonly inheritsFrom?: string;
  readonly inheritedCommitSha: string | null;
  readonly nodeCount: number;
  readonly inheritedNodeCount: number;
  readonly pendingProposalCount: number;
  readonly needsReviewCount: number;
  readonly unresolvedMissCount: number;
  readonly boundaryMode?: WorkspaceBoundaryMode;
  readonly siloId?: string;
  readonly collectionId?: string;
  readonly collectionName?: string;
  readonly peerPaths?: readonly string[];
  readonly peerNodeCount?: number;
  /** Companion short-term planner configuration from `.wikiwiz/config.yaml` (`D016`, `WOS-110`). */
  readonly planning?: WorkspacePlanningConfig;
  /** Optional `D018` decoupled storage & backup configuration. */
  readonly storageConfig?: WorkspaceStorageConfig;
  /** Optional `D018` background sync health indicator. */
  readonly syncHealth?: SyncHealthState;
  /** Optional `D019` tiered approval settings. */
  readonly approvals?: ApprovalSettingsConfig;
  /** Optional `D021` / `D024` explicit directional 1-hop read-only connections. */
  readonly connections?: readonly WorkspaceConnectionEdge[];
  /** Uncommitted Markdown changes under `<nodesDir>/` on the canonical primary vault (`D015`). */
  readonly uncommittedWikiFiles?: readonly UncommittedWikiFile[];
}

/**
 * Planned Sprint 13 Wave 1 RPC method names (`D016`, `WOS-110`).
 * Exported ahead of handler registration so Wave 1 (`@wikiwiz/runtime`, `@wikiwiz/cli`) and Wave 2
 * (`@wikiwiz/ui`) share exact wire contracts while keeping `WIKIWIZ_RPC_METHODS` strictly aligned
 * with implemented handlers until each Wave 1 ticket lands.
 */
export const WORKSPACE_CONFIGURE_PLANNING_METHOD = "workspace.configurePlanning" as const;
export const WORKSPACE_REGISTER_METHOD = "workspace.register" as const;
export const APP_CHECK_UPDATE_METHOD = "app.checkUpdate" as const;
export const APP_UPDATE_SETTINGS_METHOD = "app.updateSettings" as const;

export interface WorkspaceConfigurePlanningParams {
  readonly workspacePath?: string;
  readonly planning: WorkspacePlanningConfig;
}

export interface WorkspaceConfigurePlanningResult {
  readonly workspacePath: string;
  readonly configPath: string;
  readonly planning: WorkspacePlanningConfig;
  readonly workspace: WorkspaceSummary;
}

export interface WorkspaceRegisterParams {
  readonly workspacePath: string;
  readonly name?: string;
  readonly siloId?: string;
  readonly collectionId?: string;
}

export interface WorkspaceRegisterResult {
  readonly registered: boolean;
  readonly alreadyInitialized: boolean;
  readonly workspace: WorkspaceSummary;
  readonly registryPath: string;
}

/**
 * Passive zero-identifier release update check constants & contracts (`D014` §1a, `D016`).
 */
export const UPDATE_CHECK_CACHE_FILENAME = "update-check.json" as const;
export const UPDATE_CHECK_PREFERENCES_FILENAME = "preferences.json" as const;
/** Local release-check cache TTL (`D014` §1a Sprint 19 amendment: 4 hours, `WOS-200`). */
export const UPDATE_CHECK_TTL_MS = 4 * 60 * 60 * 1000;
/** Per-call RPC timeout ceiling for user-initiated `update.apply` upgrades (`WOS-200` / `WOS-209`). */
export const UPDATE_APPLY_RPC_TIMEOUT_MS = 120_000 as const;
export const UPDATE_CHECK_DEFAULT_REGISTRY_URL = "https://registry.npmjs.org/wikiwiz/latest" as const;
export const UPDATE_CHECK_DEFAULT_RELEASE_URL = "https://github.com/wizmodget/wikiwiz/releases" as const;
export const UPDATE_CHECK_OPT_OUT_ENV_VARS = [
  "WIKIWIZ_NO_UPDATE_CHECK",
  "DO_NOT_TRACK",
  "CI",
  "WIKIWIZ_NO_TELEMETRY",
] as const;

export const UPDATE_CHECK_HOST_CHANNELS = ["cli", "antigravity", "vscode", "dsh"] as const;
export type UpdateCheckHostChannel = (typeof UPDATE_CHECK_HOST_CHANNELS)[number];

export const UPDATE_CHECK_STATUSES = [
  "up-to-date",
  "update-available",
  "disabled",
  "offline",
  "error",
] as const;
export type UpdateCheckStatus = (typeof UPDATE_CHECK_STATUSES)[number];

export const UPDATE_INSTALL_PROVENANCES = [
  "npm-global",
  "source-checkout",
  "ephemeral-npx",
  "vscode",
  "dsh",
  "unknown",
] as const;

export type UpdateInstallProvenance = (typeof UPDATE_INSTALL_PROVENANCES)[number];

export function isUpdateInstallProvenance(value: unknown): value is UpdateInstallProvenance {
  return (
    typeof value === "string" &&
    (UPDATE_INSTALL_PROVENANCES as readonly string[]).includes(value)
  );
}

export const UPDATE_APPLY_METHOD = "update.apply" as const;

/** Local-only host OS clipboard copy RPC (`WOS-212`). */
export const APP_COPY_TEXT_METHOD = "app.copyText" as const;
export const APP_COPY_TEXT_MAX_CHARS = 32_768 as const;

export const APP_COPY_TEXT_METHODS = [
  "pbcopy",
  "clip",
  "wl-copy",
  "xclip",
  "xsel",
  "custom",
  "unavailable",
] as const;

export type AppCopyTextMethod = (typeof APP_COPY_TEXT_METHODS)[number];

export interface AppCopyTextParams {
  readonly text: string;
}

export interface AppCopyTextResult {
  readonly copied: boolean;
  readonly method?: AppCopyTextMethod;
  readonly reason?: string;
}

export interface AppCheckUpdateParams {
  /** Bypass the local cache when invoked manually ("Check for updates"). */
  readonly force?: boolean;
  readonly hostChannel?: UpdateCheckHostChannel;
}

export interface AppCheckUpdateResult {
  readonly status: UpdateCheckStatus;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly updateAvailable: boolean;
  readonly checkedAtIso: string | null;
  readonly fromCache: boolean;
  readonly updateCheckEnabled: boolean;
  readonly optOutEnvVar?: string | null;
  readonly upgradeHint: string;
  readonly upgradeCommand?: string | null;
  readonly releaseUrl: string;
  /** Detected installation provenance determining whether one-click self-update is safe (`WOS-201` / `WOS-209`). */
  readonly installProvenance?: UpdateInstallProvenance;
  /** `true` when one-click `update.apply` is supported for this install provenance and host. */
  readonly canSelfUpdate?: boolean;
  /** Plain-English explanation when `canSelfUpdate === false` (e.g. local Git dev checkout or non-writable prefix). */
  readonly selfUpdateUnsupportedReason?: string | null;
  /** Fallback CLI upgrade command when one-click update is unavailable. */
  readonly manualUpgradeCommand?: string | null;
  /** Release notes URL for the latest version (`WOS-201` / `WOS-209`). */
  readonly releaseNotesUrl?: string | null;
}

export interface UpdateApplyParams {
  readonly hostChannel?: UpdateCheckHostChannel;
  readonly targetVersion?: string;
}

export interface UpdateApplyResult {
  readonly applied: boolean;
  readonly previousVersion: string;
  readonly installedVersion: string | null;
  readonly installProvenance: UpdateInstallProvenance;
  readonly restartRequired: boolean;
  /** `true` when the host supports a 1-click Reload Window command (e.g. VS Code `workbench.action.reloadWindow`). */
  readonly canReloadHost?: boolean;
  readonly restartHint: string | null;
  readonly manualFallbackCommand: string | null;
  /** Already-installed harness configs idempotently refreshed after an `npm-global` upgrade. */
  readonly refreshedHarnesses?: readonly string[];
  readonly error: string | null;
}

export interface AppUpdateSettingsParams {
  readonly updateCheckEnabled?: boolean;
}

export interface AppUpdateSettingsResult {
  readonly updateCheckEnabled: boolean;
  readonly optOutEnvVar: string | null;
  readonly persistencePath: string;
}

/**
 * Planned Sprint 12 Wave 1b RPC method name for isolated-index `wiki/`-only Git commits (`D015`).
 * Exported ahead of handler registration so Wave 1b (`@wikiwiz/runtime`) and Wave 1c (`@wikiwiz/ui`)
 * lock the exact request/response contract while keeping `WIKIWIZ_RPC_METHODS` strictly aligned
 * with implemented handlers.
 */
export const WORKSPACE_COMMIT_WIKI_METHOD = "workspace.commitWiki" as const;

/**
 * Dedicated knowledge branch used by `storage.ratification_commit_mode: "wiki-branch"` (`D015`).
 * Protected-`main` repositories keep canonical Markdown on this branch and merge it in review.
 */
export const WIKIWIZ_RATIFICATION_WIKI_BRANCH = "wikiwiz/knowledge" as const;
export const WIKIWIZ_RATIFICATION_WIKI_BRANCH_REF = `refs/heads/${WIKIWIZ_RATIFICATION_WIKI_BRANCH}` as const;

export interface WorkspaceCommitWikiParams {
  readonly workspacePath?: string;
  /** Optional custom commit subject; defaults to a deterministic plain-English summary. */
  readonly message?: string;
  /** Optional subset of `<nodesDir>/` relative paths to commit (defaults to all uncommitted wiki files). */
  readonly paths?: readonly string[];
  /** Include autonomous `exploratory` notes alongside ratified/edited docs (defaults to `true`). */
  readonly includeExploratory?: boolean;
  /** Preview files and target ref without advancing Git refs. */
  readonly dryRun?: boolean;
}

export interface WorkspaceCommitWikiResult {
  readonly committed: boolean;
  readonly dryRun: boolean;
  readonly targetRef: string;
  readonly commitSha: string | null;
  readonly committedPaths: readonly string[];
  readonly skippedPaths: readonly string[];
  readonly summary: string;
}

export interface WikiWizSiloSummary {
  readonly siloId: string;
  readonly name: string;
  readonly workspaceCount: number;
}

export interface WikiWizCollectionSummary {
  readonly collectionId: string;
  readonly siloId: string;
  readonly name: string;
  readonly parentVaultPath?: string;
  readonly workspaceIds: readonly string[];
}

export interface WorkspaceStatusParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly siloId?: string;
  /**
   * When `true` (and no explicit `siloId` filter is supplied), returns registered/discovered
   * workspaces across every Life Silo instead of filtering `availableWorkspaces` to `activeSiloId`
   * (`D021`: `spaces_and_groups_deferred_post_v1=true`, where v1.0 UIs hide Space/Silo controls
   * and must never strand a vault in an invisible silo).
   */
  readonly includeAllSilos?: boolean;
}

export interface WorkspaceStatusResult {
  readonly activeScopeMode: WikiWebScopeMode;
  readonly currentWorkspace: WorkspaceSummary;
  readonly availableWorkspaces: readonly WorkspaceSummary[];
  readonly initialized?: boolean;
  /**
   * Explicit zero-workspace state (`D022`, Sprint 17): `true` when no valid project workspace
   * is resolved (e.g., workspace-neutral global MCP launched in a plugin directory with an empty
   * registry), routing `WikiWebShell` directly to `ZeroProjectWelcomeView` without path-regex hacks.
   */
  readonly noWorkspace?: boolean;
  readonly activeSiloId?: string;
  readonly silos?: readonly WikiWizSiloSummary[];
  readonly collections?: readonly WikiWizCollectionSummary[];
}

export function createUninitializedWorkspaceSummary(input: {
  readonly workspacePath: string;
  readonly workspaceId?: string;
  readonly name?: string;
  readonly canonicalRef?: string;
}): WorkspaceSummary {
  const cleanPath = input.workspacePath.replace(/[\\/]+$/u, "");
  const fallbackFolder =
    cleanPath.split(/[\\/]/u).filter((seg) => seg.length > 0).pop() ?? "project";
  const name = input.name?.trim() || fallbackFolder;
  const derivedId =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "") || "uninitialized-workspace";
  return {
    workspaceId: input.workspaceId?.trim() || derivedId,
    name,
    role: "product-workspace",
    workspacePath: input.workspacePath,
    canonicalRef: input.canonicalRef?.trim() || "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 0,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
  };
}

export interface WorkspaceConfigureBoundaryParams {
  readonly workspacePath?: string;
  readonly boundaryMode: WorkspaceBoundaryMode;
  readonly inheritsFrom?: string;
  readonly peerPaths?: readonly string[];
  readonly siloId?: string;
  readonly collectionId?: string;
  readonly collectionName?: string;
  readonly createParentVaultIfMissing?: boolean;
}

export interface WorkspaceConfigureBoundaryResult {
  readonly updatedManifestPath: string;
  readonly registryPath: string;
  readonly status: WorkspaceStatusResult;
}

export interface NodeCatalogItem {
  readonly id: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly topic?: string;
  readonly type: NodeType;
  readonly layer: NodeLayer;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly owners: readonly string[];
  readonly scopes: readonly ScopeSelector[];
  readonly invariants: NodeInvariants;
  readonly needsReview: boolean;
  readonly inherited: boolean;
  readonly workspaceId: string;
  readonly relativePath: string;
  readonly contentSha256: string;
  readonly governanceZone: GovernanceZone;
  readonly l0Signature: string;
  readonly l1Summary?: string;
  readonly snippet?: string;
  readonly l0Tokens: number;
  readonly l1Tokens: number;
  readonly l2Tokens: number;
  readonly outboundEdgeCount: number;
  readonly inboundEdgeCount: number;
  readonly lexicalScore?: number;
  readonly originKind?: NodeOriginKind;
  readonly originWorkspaceId?: string;
  readonly originWorkspaceName?: string;
  /** Directional 1-hop cross-vault provenance (`D021` §3, `WOS-132` / `WOS-137`). */
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

export type NodeSummary = NodeCatalogItem;

export interface NodesListParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly types?: readonly NodeType[];
  readonly statuses?: readonly EpistemicStatus[];
  readonly deliveries?: readonly DeliveryState[];
  readonly query?: string;
  readonly limit?: number;
}

export interface NodesListResult {
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly totalCount: number;
  readonly items: readonly NodeCatalogItem[];
}

export interface NodeGetParams {
  readonly nodeId: string;
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly resolution?: ResolutionTier;
}

export interface NodeGetResult {
  readonly node: WikiNode | null;
  readonly digest: NodeDigestRecord | null;
  readonly outboundEdges: readonly GraphEdgeRecord[];
  readonly inboundEdges: readonly GraphEdgeRecord[];
  readonly inboundWikilinks: readonly WikilinkRecord[];
  readonly governanceZone: GovernanceZone | null;
  readonly originKind?: NodeOriginKind;
  readonly originWorkspaceId?: string;
  readonly originWorkspaceName?: string;
  /** Resolvable absolute path to the owning workspace root for 1-click owning-vault jump (`D021` §3). */
  readonly originWorkspacePath?: string;
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

export type NodeDetail = NodeGetResult;

export type AtlasSaveMode = "auto-governed" | "stage-proposal";

export interface AtlasSaveNodeParams {
  readonly workspacePath?: string;
  readonly mode: AtlasSaveMode;
  readonly operation?: "create-node" | "patch-node" | "supersede-node";
  readonly nodeId: string;
  readonly supersedesNodeId?: string;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetRelativePath: string;
  readonly rawMarkdown: string;
  readonly baseContentSha256?: string;
  readonly rationale?: string;
  readonly scopes?: readonly ScopeSelector[];
  readonly author?: string;
  readonly provenanceRefs?: readonly ProvenanceRef[];
}

export type AtlasSaveNodeResult =
  | {
      readonly outcome: "saved-direct";
      readonly governanceZone: "autonomous-agent";
      readonly node: WikiNode;
      readonly indexSummary?: IndexRebuildSummary;
      /** Local node IDs automatically flipped to `status: superseded` (`WOS-219` / `WOS-225`). */
      readonly supersededNodeIds?: readonly string[];
      /** Directly dependent local node IDs automatically flagged `needs_review: true` (`WOS-219` / `WOS-225`). */
      readonly flaggedStaleNodeIds?: readonly string[];
    }
  | {
      readonly outcome: "staged-proposal";
      readonly governanceZone: GovernanceZone;
      readonly proposal: StagedProposalRecord;
    };

export interface ProposalTargetNodeSnapshot {
  readonly id: string;
  readonly title: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly owners: readonly string[];
  readonly scopes: readonly ScopeSelector[];
  readonly invariants: NodeInvariants;
  readonly relativePath: string;
  readonly contentSha256: string;
  readonly rawMarkdown: string;
}

export const PROPOSAL_ESCALATION_KINDS = [
  "updates-canonical-doc",
  "new-ratified-governance",
  "supersedes-prior-ruling",
  "contradiction-or-drift",
  "promotes-active-truth",
] as const;

export type ProposalEscalationKind = (typeof PROPOSAL_ESCALATION_KINDS)[number];

export function isProposalEscalationKind(value: unknown): value is ProposalEscalationKind {
  return (
    typeof value === "string" &&
    (PROPOSAL_ESCALATION_KINDS as readonly string[]).includes(value)
  );
}

export interface ProposalHumanBrief {
  readonly context: string;
  readonly proposedChange: string;
  readonly whyItMatters: string;
  readonly whyHumanNeeded: string;
  readonly escalationKind: ProposalEscalationKind;
}

export interface InboxProposalItem {
  readonly proposal: StagedProposalRecord;
  readonly currentTargetNode: ProposalTargetNodeSnapshot | null;
  readonly baseFreshness?: ProposalBaseFreshness;
  readonly currentHeadSha256?: string | null;
  /**
   * Current canonical document head SHA-256 at preview time (`WOS-190` / `WOS-191`), passed back
   * as `ProposalReviewInput.expectedHeadSha256` for atomic CAS on rebased or conflict resolution.
   */
  readonly headContentSha256?: string | null;
  /** 3-way rebase status against current document head (`"up-to-date" | "auto-rebased" | "conflict" | "missing-ancestor"`). */
  readonly rebaseStatus?: ProposalRebaseStatus;
  /** Where the common ancestor Markdown was recovered for 3-way rebasing. */
  readonly ancestorSource?: ProposalAncestorSource;
  /** Cleanly 3-way auto-rebased Markdown ready for 1-click approval when `rebaseStatus === "auto-rebased"`. */
  readonly rebasedMarkdown?: string | null;
  /** Deterministic non-destructive keep-both Markdown candidate (zero Git conflict markers) on overlaps. */
  readonly keepBothMarkdown?: string | null;
  /** Section-level overlaps requiring explicit resolution when `rebaseStatus === "conflict"`. */
  readonly conflictSections?: readonly MarkdownConflictSection[];
  /** Count of disjoint/append-only sections auto-merged cleanly (collapsible in `Before & after`). */
  readonly autoMergedSectionCount?: number;
  /** `true` when scalar YAML frontmatter fields conflicted. */
  readonly frontmatterConflict?: boolean;
  /** Conflicting frontmatter field keys when `frontmatterConflict === true`. */
  readonly conflictingFrontmatterKeys?: readonly string[];
  /**
   * ISO-8601 timestamp when an accepted/edited-and-accepted proposal was later reversed via
   * `changes.undo` (`WOS-171`, `WOS-190`). Joined from `recent_changes.undone_at` while keeping
   * `proposal.status` immutable (`"accepted"` / `"edited-and-accepted"`).
   */
  readonly undoneAt?: string | null;
  readonly plainSummary?: string;
  readonly humanBrief?: ProposalHumanBrief;
  /** Optional compact 1-pill + 2-part implication-first brief (`D020` §1). */
  readonly briefV2?: ProposalBriefV2;
  /** Optional grouping key uniting overlapping pending drafts targeting the same doc (`D020` §2). */
  readonly groupKey?: string;
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly approvalCategory?: ApprovalCategory;
}

export interface ProposalsListParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly statuses?: readonly ProposalStatus[];
  readonly producerId?: string;
  readonly modelTier?: ProposalProducerTier;
  readonly candidateNodeType?: NodeType;
  readonly candidateEpistemicStatus?: EpistemicStatus;
  readonly targetNodeId?: string;
  readonly limit?: number;
}

export interface ProposalsListResult {
  readonly workspaceId: string;
  readonly countsByStatus: Readonly<Record<ProposalStatus, number>>;
  readonly items: readonly InboxProposalItem[];
  /** Count of routine updates auto-saved today for the quiet Inbox footer link (`D019` §5, `D020` §2). */
  readonly autoSavedTodayCount?: number;
}

/** Read-only staging revision probe method for live Inbox auto-refresh (`D005`, `D019`, Sprint 17). */
export const PROPOSALS_GET_REVISION_METHOD = "proposals.getRevision" as const;

export interface ProposalsGetRevisionParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
}

export interface ProposalsGetRevisionResult {
  readonly workspaceId: string;
  readonly revision: string;
  readonly pendingCount: number;
  readonly latestUpdatedAt: string | null;
}

export interface ProposalSubmitParams {
  readonly workspacePath?: string;
  readonly submission: ProposalSubmission;
  readonly sessionId?: string;
  readonly harness?: string;
}

export interface ProposalSubmitResult {
  readonly proposal: StagedProposalRecord;
  /** Optional `D019` routing outcome (`"scratch"` | `"auto-saved"` | `"inbox"`). */
  readonly routingTier?: RoutingTier;
  /** Matching `recent_changes.change_id` when auto-saved directly (`D019`). */
  readonly changeId?: string;
  readonly transcriptVerified?: boolean;
  /** Plain-English note when downgraded or escalated to Inbox (`D019` §3–§4). */
  readonly escalationNote?: string;
  /** Local node IDs automatically flipped to `status: superseded` on Tier 2 auto-save (`WOS-219` / `WOS-225`). */
  readonly supersededNodeIds?: readonly string[];
  /** Directly dependent local node IDs automatically flagged `needs_review: true` on Tier 2 auto-save (`WOS-219` / `WOS-225`). */
  readonly flaggedStaleNodeIds?: readonly string[];
  /** Earlier pending proposal IDs on the same document retired when this combined draft landed. */
  readonly supersededProposalIds?: readonly string[];
}

export const PROPOSALS_DRAFT_COMBINED_METHOD = "proposals.draftCombined" as const;
export const PROPOSALS_RESTORE_SUPERSEDED_METHOD = "proposals.restoreSuperseded" as const;

export interface ProposalsDraftCombinedParams {
  readonly workspacePath?: string;
  /** Pending conflicting proposal IDs targeting the same document to combine. */
  readonly proposalIds: readonly string[];
  readonly targetNodeId?: string;
}

export interface ProposalsDraftCombinedResult {
  /** `"ai-combined"` when Plane A Background AI staged a combined draft; `"fallback"` otherwise. */
  readonly mode: "ai-combined" | "fallback";
  readonly proposal?: StagedProposalRecord;
  readonly supersededProposalIds: readonly string[];
  readonly message: string;
}

export interface ProposalsRestoreSupersededParams {
  readonly workspacePath?: string;
  /** Combined proposal ID whose superseded earlier drafts should be restored to `pending`. */
  readonly combinedProposalId: string;
  readonly reviewer?: string;
}

export interface ProposalsRestoreSupersededResult {
  readonly restoredProposals: readonly StagedProposalRecord[];
  readonly restoredCount: number;
}

export interface ProposalReviewParams {
  readonly workspacePath?: string;
  readonly review: ProposalReviewInput;
}

export interface ProposalReviewResult {
  readonly proposal: StagedProposalRecord;
  readonly telemetryEvent: ProposalReviewTelemetryEvent;
  readonly appliedRelativePath?: string;
  readonly indexSummary?: IndexRebuildSummary;
  /** Optional `D018` / `D020` receipt when approved directly or inline with real 1-click Undo. */
  readonly approveReceipt?: ProposalDirectApproveReceipt;
  readonly changeId?: string;
  /** Resolution mode actually applied when reviewing a diverged proposal (`WOS-190` / `WOS-191`). */
  readonly appliedResolution?: ProposalReviewResolution;
  /** Canonical head SHA-256 of the target document immediately after applying this review. */
  readonly resultingHeadSha256?: string | null;
  /** Local node IDs automatically flipped to `status: superseded` on ratification (`WOS-219` / `WOS-225`). */
  readonly supersededNodeIds?: readonly string[];
  /** Directly dependent local node IDs automatically flagged `needs_review: true` on ratification (`WOS-219` / `WOS-225`). */
  readonly flaggedStaleNodeIds?: readonly string[];
}

export interface LineageGraphNode {
  readonly id: string;
  readonly title: string;
  readonly type: NodeType;
  readonly layer: NodeLayer;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly scopes: readonly ScopeSelector[];
  readonly inherited: boolean;
  readonly workspaceId: string;
  readonly needsReview: boolean;
  readonly hopDistance: number | null;
  readonly workRefUris: readonly string[];
  readonly originKind?: NodeOriginKind;
  readonly originWorkspaceId?: string;
  readonly originWorkspaceName?: string;
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

export interface StalenessCascadeAlert {
  readonly upstreamNodeId: string;
  readonly upstreamReason: "needs-review" | "superseded";
  readonly impactedNodeIds: readonly string[];
}

export interface ContradictionAlert {
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly verb: "contradicts" | "challenges";
}

export interface SupersededTombstoneAlert {
  readonly supersededNodeId: string;
  readonly supersedingNodeId: string;
  readonly tombstoneLine: string;
}

export interface GraphAnomaliesSummary {
  readonly stalenessCascades: readonly StalenessCascadeAlert[];
  readonly unresolvedContradictions: readonly ContradictionAlert[];
  readonly supersededTombstones: readonly SupersededTombstoneAlert[];
  readonly unaddressedProblemIds: readonly string[];
}

export interface GraphImpactParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly focalNodeId?: string;
  readonly maxHops?: 1 | 2 | 3;
  readonly includeArchived?: boolean;
}

export interface GraphImpactResult {
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly focalNodeId: string | null;
  readonly maxHops: 1 | 2 | 3;
  readonly nodes: readonly LineageGraphNode[];
  readonly edges: readonly GraphEdgeRecord[];
  readonly anomalies: GraphAnomaliesSummary;
}

export interface ContextCompileRpcParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly request: ContextCompileRequest;
}

export interface ContextCompileRpcResult {
  readonly pack: ContextPack;
  readonly prunerBudget: ToolPrunerBudgetReport;
  readonly unresolvedMisses?: readonly ContextMissRecord[];
}

export interface PendingProposalSummary {
  readonly proposalId: string;
  readonly operation: ProposalSubmission["operation"];
  readonly targetNodeId: string;
  readonly targetTitle: string;
  readonly targetNodeExists: boolean;
  readonly supersedesNodeId: string | null;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetRelativePath: string;
  readonly rationale: string;
  readonly producerId: string;
  readonly modelTier: ProposalProducerTier;
  readonly confidence: number | null;
  readonly scopes: readonly ScopeSelector[];
  readonly provenanceRefs: readonly ProvenanceRef[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly baseContentSha256?: string | null;
  readonly baseFreshness?: ProposalBaseFreshness;
  readonly currentHeadSha256?: string | null;
  readonly headContentSha256?: string | null;
  readonly rebaseStatus?: ProposalRebaseStatus;
  readonly conflictSectionCount?: number;
  readonly autoMergedSectionCount?: number;
  readonly plainSummary?: string;
  readonly humanBrief?: ProposalHumanBrief;
  /** Optional compact 1-pill + 2-part implication-first brief (`D020` §1). */
  readonly briefV2?: ProposalBriefV2;
  /** Optional grouping key uniting overlapping pending drafts targeting the same doc (`D020` §2). */
  readonly groupKey?: string;
  readonly userDirectedQuote?: string | null;
  readonly transcriptVerified?: boolean | null;
  readonly approvalCategory?: ApprovalCategory;
}

export interface BlindSpotCluster {
  readonly clusterKey: string;
  readonly label: string;
  readonly scopes: readonly ScopeSelector[];
  readonly missIds: readonly string[];
  readonly missCount: number;
  readonly reasons: readonly ContextMissRecord["reason"][];
  readonly sampleQueries: readonly string[];
  readonly workRefs: readonly string[];
  readonly latestMissAt: string;
  readonly misses: readonly ContextMissRecord[];
}

export interface HarvesterScheduleHint {
  readonly label: string;
  readonly localScheduleLabel: string;
  readonly rrule: string;
  readonly taskTitle: string;
  readonly scheduled?: boolean;
}

export type SweeperScheduleState = HarvesterScheduleHint;

export interface TelemetryCatchUpParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly proposalLimit?: number;
  readonly missLimit?: number;
  readonly reviewEventLimit?: number;
  readonly sinceIso?: string;
}

export interface TelemetryCatchUpResult {
  readonly workspaceId: string;
  readonly pendingProposals: readonly PendingProposalSummary[];
  readonly pendingTargetNodeIds: readonly string[];
  readonly blindSpotClusters: readonly BlindSpotCluster[];
  readonly unresolvedMissCount: number;
  readonly recentCertifications: readonly ProposalReviewTelemetryEvent[];
  readonly recentReviewEvents: readonly ProposalReviewTelemetryEvent[];
  readonly latestHarvesterRun: MetabolismRunRecord | null;
  readonly latestMetabolismRun: MetabolismRunRecord | null;
  readonly harvesterSchedule: HarvesterScheduleHint;
  readonly sweeperSchedule?: SweeperScheduleState;
  readonly attentionCount: number;
  /** Count of routine updates auto-saved today for the quiet Inbox footer link (`D019` §5, `D020` §2). */
  readonly autoSavedTodayCount?: number;
}

export interface MetabolismRunNowParams {
  readonly workspacePath?: string;
  readonly dryRun?: boolean;
  readonly noLinear?: boolean;
  readonly maxProposals?: number;
  readonly sinceIso?: string;
  readonly untilIso?: string;
  readonly teamKey?: string;
}

export interface MetabolismRunNowResult extends DailyHarvestReport {
  readonly noLinear: boolean;
  readonly statusLine: string;
  readonly prunerBudget: ToolPrunerBudgetReport;
  readonly truncatedForPruner: boolean;
  readonly contradictionCount?: number;
  readonly staleSpecCount?: number;
  readonly noteClusterCount?: number;
  /** Exploratory notes detected as already promoted into canonical docs (`D016`, `WOS-114`). */
  readonly promotedNoteCount?: number;
  /** Actionable corpus-hygiene proposals staged during this Sweep (`D016`, `WOS-114`). */
  readonly corpusProposalsStaged?: number;
  /** Whether a host or BYOK LLM route was active for this Sweep (`D016`, `WOS-114`). */
  readonly llmAvailable?: boolean;
}

export interface SearchAskCitedParams {
  readonly query: string;
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly limit?: number;
}

export interface CitedSourceSpan {
  readonly citationNumber: number;
  readonly nodeId: string;
  readonly title: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly excerpt: string;
  /** Directional 1-hop cross-vault provenance (`D021` §3, `WOS-132` / `WOS-137`). */
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

export interface CitedAnswerSentence {
  readonly sentenceIndex: number;
  readonly text: string;
  readonly citations: readonly CitedSourceSpan[];
  readonly citationNumbers: readonly number[];
}

export const SEARCH_ASK_CITED_SYNTHESIS_MODES = ["llm", "passages-only"] as const;
export type SearchAskCitedSynthesisMode = (typeof SEARCH_ASK_CITED_SYNTHESIS_MODES)[number];

export interface SearchAskCitedResult {
  readonly workspaceId: string;
  readonly query: string;
  readonly sentences: readonly CitedAnswerSentence[];
  readonly sources: readonly CitedSourceSpan[];
  readonly answerText: string;
  readonly empty: boolean;
  readonly synthesisMode?: SearchAskCitedSynthesisMode;
  /** Execution plane serving this query (`D023` §1, `WOS-137`). */
  readonly plane?: BackgroundAiPlane;
  /** Structured `Ask in chat` handoff payload when no direct Plane B model is active (`D023` §1). */
  readonly handoff?: AiChatHandoffPayload;
  readonly prunerBudget: ToolPrunerBudgetReport;
}

export const PROSE_SIMPLIFY_SYNTHESIS_MODES = ["llm", "unavailable"] as const;
export type ProseSimplifySynthesisMode = (typeof PROSE_SIMPLIFY_SYNTHESIS_MODES)[number];

export interface ProseSimplifyParams {
  readonly passage: string;
  readonly nodeTitle?: string;
  readonly nodeId?: string;
  readonly nodeType?: NodeType;
  readonly workspacePath?: string;
}

export interface ProseSimplifyResult {
  readonly workspaceId: string;
  readonly originalPassage: string;
  readonly simplifiedPassage: string;
  readonly synthesisMode: ProseSimplifySynthesisMode;
  readonly reason?: string;
  /** Execution plane serving inline Simplify (`D023` §1, `WOS-136`). */
  readonly plane?: BackgroundAiPlane;
  readonly available?: boolean;
  readonly prunerBudget: ToolPrunerBudgetReport;
}

export const HOME_NODE_ID = "home" as const;
export const HOME_RELATIVE_PATH = "wiki/home.md" as const;
export const HOME_MAX_WORDS_BUDGET = 350 as const;

export const HOME_STORY_SECTIONS = [
  "history",
  "principles-and-values",
  "current-state",
  "future-direction",
] as const;

export type HomeStorySectionId = (typeof HOME_STORY_SECTIONS)[number];

export const HOME_STORY_SECTION_HEADINGS: Readonly<Record<HomeStorySectionId, string>> = {
  history: "History",
  "principles-and-values": "Principles and values",
  "current-state": "Current state",
  "future-direction": "Future direction",
} as const;

export function isHomeStorySectionId(value: unknown): value is HomeStorySectionId {
  return (
    typeof value === "string" &&
    (HOME_STORY_SECTIONS as readonly string[]).includes(value)
  );
}

export const HOME_BOOTSTRAP_SYNTHESIS_MODES = ["llm", "deterministic-template"] as const;
export type HomeBootstrapSynthesisMode = (typeof HOME_BOOTSTRAP_SYNTHESIS_MODES)[number];

export function isHomeBootstrapSynthesisMode(
  value: unknown,
): value is HomeBootstrapSynthesisMode {
  return (
    typeof value === "string" &&
    (HOME_BOOTSTRAP_SYNTHESIS_MODES as readonly string[]).includes(value)
  );
}

export interface HomeBootstrapParams {
  readonly workspacePath?: string;
  readonly scopeMode?: WikiWebScopeMode;
  readonly workspaceName?: string;
}

export interface HomeBootstrapResult {
  readonly workspaceId: string;
  readonly targetNodeId?: typeof HOME_NODE_ID;
  readonly targetRelativePath?: typeof HOME_RELATIVE_PATH;
  readonly draftMarkdown: string;
  readonly synthesisMode: HomeBootstrapSynthesisMode;
  readonly sourceNodeCount: number;
  readonly sourceNodeIds?: readonly string[];
  readonly wordCount?: number;
  readonly reason?: string;
  readonly prunerBudget?: ToolPrunerBudgetReport;
}

export const WIKIWIZ_AI_SETTINGS_PERSISTENCE_MODES = [
  "dsh-config",
  "workspace-telemetry",
  "memory",
] as const;

export type WikiWizAiSettingsPersistenceMode =
  (typeof WIKIWIZ_AI_SETTINGS_PERSISTENCE_MODES)[number];

export function isWikiWizAiSettingsPersistenceMode(
  value: unknown,
): value is WikiWizAiSettingsPersistenceMode {
  return (
    typeof value === "string" &&
    (WIKIWIZ_AI_SETTINGS_PERSISTENCE_MODES as readonly string[]).includes(value)
  );
}

export const DEFAULT_AUTO_CAPTURE_ENABLED = true as const;

export const WIKIWIZ_BYOK_PROVIDERS = [
  "openai-compatible",
  "anthropic",
  "gemini",
  "ollama",
] as const;

export type WikiWizByokProvider = (typeof WIKIWIZ_BYOK_PROVIDERS)[number];

export function isWikiWizByokProvider(value: unknown): value is WikiWizByokProvider {
  return (
    typeof value === "string" &&
    (WIKIWIZ_BYOK_PROVIDERS as readonly string[]).includes(value)
  );
}

/**
 * Opt-in BYOK / local Ollama distillation endpoint summary (`D014`, `D015`).
 * Strictly disabled by default; never includes raw API secret values over RPC.
 */
export interface WikiWizByokConfigSummary {
  readonly enabled: boolean;
  readonly provider: WikiWizByokProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKeyEnvVar?: string;
}

export interface WikiWizAiSettings {
  readonly autoCaptureEnabled: boolean;
  readonly backgroundModel: WikiWizAiModelSelection | null;
  readonly defaultModel: WikiWizAiModelSelection | null;
  readonly effectiveModel: WikiWizAiModelSelection | null;
  readonly availableModels: readonly WikiWizAiModelOption[];
  readonly persistenceMode: WikiWizAiSettingsPersistenceMode;
  readonly byokConfig?: WikiWizByokConfigSummary | null;
  readonly credential?: AiCredentialStatus;
}

export interface AiSettingsGetParams {
  readonly workspacePath?: string;
}

export type AiSettingsGetResult = WikiWizAiSettings;

export interface AiSettingsUpdateParams {
  readonly workspacePath?: string;
  readonly autoCaptureEnabled?: boolean;
  readonly backgroundModel?: WikiWizAiModelSelection | null;
}

export type AiSettingsUpdateResult = WikiWizAiSettings;

export const ONBOARDING_SOURCE_KINDS = [
  "readme",
  "agent-guide",
  "doc",
  "adr",
  "manifest",
] as const;

export type OnboardingSourceKind = (typeof ONBOARDING_SOURCE_KINDS)[number];

export function isOnboardingSourceKind(value: unknown): value is OnboardingSourceKind {
  return (
    typeof value === "string" &&
    (ONBOARDING_SOURCE_KINDS as readonly string[]).includes(value)
  );
}

export interface OnboardingSourceItem {
  readonly relativePath: string;
  readonly kind: OnboardingSourceKind;
  readonly byteLength: number;
  readonly summary: string;
}

export interface OnboardingPreviewParams {
  readonly workspacePath?: string;
}

export interface OnboardingPreviewResult {
  readonly workspacePath: string;
  readonly projectName: string;
  readonly alreadyInitialized: boolean;
  readonly sources: readonly OnboardingSourceItem[];
  readonly recentCommitSubjects: readonly string[];
  readonly totalScannedBytes: number;
  readonly aiSettings: WikiWizAiSettings;
  /** `true` when pre-existing docs/files/history exist; `false` for brand-new empty folders (`D016`). */
  readonly hasExistingProjectSignals?: boolean;
  /** `"empty-vault"` for brand-new folders (auto-start empty); `"starter-pack"` for existing repos (`D016`). */
  readonly recommendedMode?: OnboardingRunMode;
  /** Humanized folder basename ignoring `package.json` `name` (`D022` §4). */
  readonly humanizedFolderName?: string;
  /** `true` when `workspacePath` is inside a Git repository (`D018` §2, `D022` §4). */
  readonly isGitRepo?: boolean;
  /** Suggested explicit `D018` storage mode (`"managed-separate"` or `"in-repo"`). */
  readonly defaultStorageMode?: StorageMode;
  /** Available harness models for one-time starter-draft synthesis (`D022` §4). */
  readonly availableStarterModels?: readonly WikiWizAiModelOption[];
  /** Best/highest available starter-draft model identifier (`null` when offline/rules-only). */
  readonly recommendedStarterModelId?: string | null;
  /** Matching `D018` flipped-pointer backup vault slug when detected (`D022` §3). */
  readonly matchedBackupVaultSlug?: string | null;
  /** Expanded scan targets inspected during preview (e.g. package READMEs, `rfcs/`, `architecture/`, `wiki/`). */
  readonly scannedDirectories?: readonly string[];
}

export const ONBOARDING_RUN_MODES = ["starter-pack", "empty-vault"] as const;
export type OnboardingRunMode = (typeof ONBOARDING_RUN_MODES)[number];

export function isOnboardingRunMode(value: unknown): value is OnboardingRunMode {
  return (
    typeof value === "string" &&
    (ONBOARDING_RUN_MODES as readonly string[]).includes(value)
  );
}

export interface OnboardingStarterDraftSummary {
  readonly nodeId: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly topic?: string;
  readonly type: NodeType;
  readonly relativePath: string;
  readonly proposalId: string;
}

export interface OnboardingRunParams {
  readonly workspacePath?: string;
  readonly mode?: OnboardingRunMode;
  readonly projectName?: string;
  /** Optional explicit `D018` storage mode (`"managed-separate"` | `"in-repo"`). */
  readonly storageMode?: StorageMode;
  /** Optional `D018` §2 in-repo Git history policy when `storageMode === "in-repo"` on a Git repo. */
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  /** Optional selected starter-draft synthesis model ID (`D022` §4). */
  readonly starterModelId?: string | null;
  /** Optional initial backup configuration for `managed-separate` vaults (`D018` §3). */
  readonly backup?: WorkspaceBackupConfig | null;
  /** Optional initial companion short-term planner choice persisted in `.wikiwiz/config.yaml` (`D016`). */
  readonly planning?: WorkspacePlanningConfig;
}

export interface OnboardingRunResult {
  readonly initialized: true;
  readonly mode: OnboardingRunMode;
  readonly workspaceId?: string;
  /** Effective `D018` storage mode written during initialization. */
  readonly storageMode?: StorageMode;
  /** Absolute vault root containing `.wikiwiz/` and `wiki/`. */
  readonly vaultPath?: string;
  readonly createdConfigPath: string;
  readonly stagedProposals: readonly PendingProposalSummary[];
  readonly starterDrafts?: readonly OnboardingStarterDraftSummary[];
  readonly usedLlm: boolean;
  readonly fallbackReason?: string;
}

// ============================================================================
// Sprint 15 Planned RPC Contracts & Two-Plane Background AI (`D018`–`D024`, `WOS-132`)
// ============================================================================

/**
 * Planned Sprint 15 Wave 2 RPC method names (`D018`–`D024`, `WOS-132`).
 * Exported ahead of handler registration so Wave 2 (`WOS-133`–`WOS-137`) and Wave 3 (`WOS-139`–`WOS-142`)
 * compile against locked wire contracts while keeping `WIKIWIZ_RPC_METHODS` strictly aligned with
 * the 24 currently-implemented handlers until `WOS-138` wires the handlers into `service/index.ts`.
 */
export const STORAGE_GET_STATUS_METHOD = "storage.getStatus" as const;
export const STORAGE_CONFIGURE_METHOD = "storage.configure" as const;
export const STORAGE_MOVE_LOCATION_METHOD = "storage.moveLocation" as const;
export const STORAGE_SYNC_NOW_METHOD = "storage.syncNow" as const;
export const CHANGES_LIST_RECENT_METHOD = "changes.listRecent" as const;
export const CHANGES_UNDO_METHOD = "changes.undo" as const;
export const CHANGES_UNDO_SWEEP_METHOD = "changes.undoSweep" as const;
export const CHANGES_ASK_NEXT_TIME_METHOD = "changes.askNextTime" as const;
export const APPROVALS_GET_SETTINGS_METHOD = "approvals.getSettings" as const;
export const APPROVALS_UPDATE_SETTINGS_METHOD = "approvals.updateSettings" as const;
export const WORKSPACE_SET_CONNECTION_EDGE_METHOD = "workspace.setConnectionEdge" as const;
export const WORKSPACE_RENAME_METHOD = "workspace.rename" as const;
export const WORKSPACE_UNREGISTER_METHOD = "workspace.unregister" as const;
export const WORKSPACE_DISCOVER_OPEN_FOLDERS_METHOD = "workspace.discoverOpenFolders" as const;
export const WORKSPACE_PICK_FOLDER_METHOD = "workspace.pickFolder" as const;
export const ONBOARDING_INITIALIZE_METHOD = "onboarding.initialize" as const;
export const AI_SAVE_API_KEY_METHOD = "ai.saveApiKey" as const;
export const AI_DELETE_API_KEY_METHOD = "ai.deleteApiKey" as const;
export const AI_GET_GLOBAL_SETTINGS_METHOD = "ai.getGlobalSettings" as const;
export const AI_UPDATE_GLOBAL_SETTINGS_METHOD = "ai.updateGlobalSettings" as const;
export const AI_TEST_CONNECTION_METHOD = "ai.testConnection" as const;
export const AI_LIST_HOST_MODELS_METHOD = "ai.listHostModels" as const;
export const AI_HANDOFF_ACTION_METHOD = "ai.handoffAction" as const;

// --- D018 Storage & Two-Tier Undo ---

export interface StorageGetStatusParams {
  readonly workspacePath?: string;
}

export interface StorageGetStatusResult {
  readonly workspaceId: string;
  readonly workspacePath: string;
  readonly mode: StorageMode;
  readonly vaultPath: string;
  readonly isGitRepo: boolean;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly pendingGitInitChoice?: boolean;
  readonly backup?: WorkspaceBackupConfig | null;
  readonly syncHealth: SyncHealthState;
  readonly syncMessage?: string | null;
  readonly lastSyncedAt?: string | null;
  readonly pendingCommitCount: number;
  readonly hasConflict: boolean;
  readonly quietWindowMs: number;
}

export interface StorageConfigureParams {
  readonly workspacePath?: string;
  readonly mode?: StorageMode;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly backup?: WorkspaceBackupConfig | null;
  readonly pendingGitInitChoice?: boolean;
}

export interface StorageConfigureResult {
  readonly status: StorageGetStatusResult;
  readonly configPath: string;
  readonly matchedVaults?: readonly string[];
}

export interface StorageMoveLocationParams {
  readonly workspacePath?: string;
  readonly targetMode: StorageMode;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly backup?: WorkspaceBackupConfig | null;
}

export interface StorageMoveLocationResult {
  readonly moved: boolean;
  readonly previousMode: StorageMode;
  readonly previousVaultPath: string;
  readonly newMode: StorageMode;
  readonly newVaultPath: string;
  readonly filesMovedCount: number;
  readonly status: StorageGetStatusResult;
}

export interface StorageSyncNowParams {
  readonly workspacePath?: string;
  readonly pull?: boolean;
  readonly push?: boolean;
}

export interface StorageSyncNowResult {
  readonly synced: boolean;
  readonly syncHealth: SyncHealthState;
  readonly commitSha?: string | null;
  readonly pulledCommitSha?: string | null;
  readonly pushed?: boolean;
  readonly conflictProposalIds?: readonly string[];
  readonly stashedChangeIds?: readonly string[];
  readonly message?: string;
  readonly status: StorageGetStatusResult;
}

export interface ChangesListRecentParams extends ListRecentChangesOptions {
  readonly workspacePath?: string;
}

export interface ChangesListRecentResult {
  readonly workspaceId: string;
  readonly items: readonly RecentChangeReceipt[];
  readonly totalCount: number;
  readonly autoSavedTodayCount?: number;
}

export interface ChangesUndoParams {
  readonly workspacePath?: string;
  readonly changeId: string;
}

export interface ChangesUndoResult {
  readonly undone: boolean;
  readonly receipt: ProposalUndoReceipt;
  readonly change: RecentChangeReceipt;
}

/** Request payload for whole-sweep Undo (`changes.undoSweep`, `D018` / `D019` / `D023`, `WOS-201` / `WOS-206`). */
export interface ChangesUndoSweepParams {
  readonly workspacePath?: string;
  readonly sweepRunId: string;
}

/** Per-file reversal outcome returned by `changes.undoSweep` (`WOS-201` / `WOS-206`). */
export interface ChangesUndoSweepFileOutcome {
  readonly changeId: string;
  readonly relativePath: string;
  readonly nodeId: string;
  readonly undone: boolean;
  readonly restoredFrom: "before-markdown" | "deleted-new-file" | "skipped";
  readonly error?: string;
}

/** Aggregated result returned by `changes.undoSweep` (`WOS-201` / `WOS-206`). */
export interface ChangesUndoSweepResult {
  readonly sweepRunId: string;
  readonly undoneCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly outcomes: readonly ChangesUndoSweepFileOutcome[];
}

export interface ChangesAskNextTimeParams {
  readonly workspacePath?: string;
  readonly category: ApprovalCategory;
  readonly changeId?: string;
  /** Defaults to `"inbox"` ("Ask in Inbox for future [category]"). */
  readonly action?: ApprovalCategoryAction;
}

export interface ChangesAskNextTimeResult {
  readonly updated: boolean;
  readonly category: ApprovalCategory;
  readonly action: ApprovalCategoryAction;
  readonly settings: ApprovalSettingsConfig;
}

// --- D019 Tiered Approvals ---

export interface ApprovalsGetSettingsParams {
  readonly workspacePath?: string;
}

export interface ApprovalsGetSettingsResult {
  readonly workspaceId: string;
  readonly settings: ApprovalSettingsConfig;
  readonly effectiveByCategory: Readonly<Record<ApprovalCategory, ApprovalCategoryAction>>;
  readonly hardFloorReasons: readonly AlwaysInboxHardFloorReason[];
  readonly transcriptVerificationSupported?: boolean;
}

export interface ApprovalsUpdateSettingsParams {
  readonly workspacePath?: string;
  readonly preset?: ApprovalPreset;
  /** Pass `null` for a category key to clear its override and inherit the active preset default. */
  readonly categoryOverrides?: Readonly<Partial<Record<ApprovalCategory, ApprovalCategoryAction | null>>>;
}

export interface ApprovalsUpdateSettingsResult extends ApprovalsGetSettingsResult {
  readonly configPath: string;
}

// --- D021 / D022 / D024 Directional Connections, Lifecycle & Onboarding ---

export interface WorkspaceSetConnectionEdgeParams {
  readonly workspacePath?: string;
  readonly targetWorkspaceId: string;
  readonly targetWorkspacePath?: string;
  readonly activeReadsPeer: boolean;
  readonly peerReadsActive: boolean;
}

export interface WorkspaceSetConnectionEdgeResult {
  readonly edge: WorkspaceConnectionEdge;
  readonly connections: readonly WorkspaceConnectionEdge[];
  readonly updatedActiveConfigPath?: string;
  readonly updatedPeerConfigPath?: string;
  readonly status?: WorkspaceStatusResult;
}

export interface WorkspaceRenameParams {
  readonly workspacePath?: string;
  readonly workspaceId?: string;
  readonly name: string;
}

export interface WorkspaceRenameResult {
  readonly workspaceId: string;
  readonly previousName: string;
  readonly name: string;
  readonly workspace: WorkspaceSummary;
  readonly updatedConfigPath?: string;
  readonly registryPath: string;
}

export interface WorkspaceUnregisterParams {
  readonly workspacePath?: string;
  readonly workspaceId?: string;
}

export interface WorkspaceUnregisterResult {
  readonly unregistered: boolean;
  readonly workspaceId: string;
  readonly workspacePath: string;
  /** Always `false` per `workspace_remove_never_deletes_wiki: true` (`D022`). */
  readonly deletedFiles: false;
  readonly removedConnectionCount?: number;
  readonly nextWorkspace?: WorkspaceSummary | null;
  readonly registryPath: string;
}

export interface WorkspaceDiscoverOpenFoldersParams {
  readonly includeInitialized?: boolean;
}

export type DiscoveredOpenFolderSource = "dsh" | "vscode" | "mcp-roots" | "recent" | "other";

export interface DiscoveredOpenFolder {
  readonly folderPath: string;
  readonly displayName: string;
  readonly source: DiscoveredOpenFolderSource;
  readonly alreadyInitialized: boolean;
  readonly alreadyRegistered: boolean;
  readonly isGitRepo?: boolean;
  readonly hasExistingProjectSignals?: boolean;
  readonly matchedBackupVaultSlug?: string | null;
}

export interface WorkspaceDiscoverOpenFoldersResult {
  readonly folders: readonly DiscoveredOpenFolder[];
  readonly supportsNativePicker: boolean;
}

export interface WorkspacePickFolderParams {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly openLabel?: string;
}

export interface WorkspacePickFolderResult {
  readonly cancelled: boolean;
  readonly folderPath: string | null;
  readonly displayName?: string | null;
  readonly supportsNativePicker: boolean;
}

/**
 * Storage-first `onboarding.initialize` payload (`D018` + `D022` §4, `WOS-132`).
 * Requires an explicit `storageMode` (`onboarding_requires_explicit_storage_mode: true`).
 */
export interface OnboardingInitializeParams extends OnboardingRunParams {
  readonly storageMode: StorageMode;
}

export type OnboardingInitializeResult = OnboardingRunResult;

// --- D023 Two-Plane Global Background AI & OS-Vault Credentials ---

/**
 * Four global Background AI sources (`D023` §2, locked in `WOS-132`).
 */
export const BACKGROUND_AI_SOURCES = ["host-builtin", "ollama", "api-key", "off"] as const;
export type BackgroundAiSource = (typeof BACKGROUND_AI_SOURCES)[number];

export function isBackgroundAiSource(value: unknown): value is BackgroundAiSource {
  return (
    typeof value === "string" &&
    (BACKGROUND_AI_SOURCES as readonly string[]).includes(value)
  );
}

/**
 * Execution planes across async authoring (Plane A) and sub-second inline helpers (Plane B) (`D023` §1).
 */
export const BACKGROUND_AI_PLANES = [
  "direct",
  "host-agent",
  "coding-agent-handoff",
  "rules-only",
] as const;
export type BackgroundAiPlane = (typeof BACKGROUND_AI_PLANES)[number];

export function isBackgroundAiPlane(value: unknown): value is BackgroundAiPlane {
  return (
    typeof value === "string" &&
    (BACKGROUND_AI_PLANES as readonly string[]).includes(value)
  );
}

/**
 * Encrypted OS-native, zero-disk env-var, or explicit session-memory credential backends (`D023` §3).
 */
export const CREDENTIAL_STORAGE_KINDS = [
  "vscode-secret-storage",
  "macos-keychain",
  "windows-dpapi",
  "linux-libsecret",
  "env-var-ref",
  "session-memory",
  "none",
] as const;
export type CredentialStorageKind = (typeof CREDENTIAL_STORAGE_KINDS)[number];

export function isCredentialStorageKind(value: unknown): value is CredentialStorageKind {
  return (
    typeof value === "string" &&
    (CREDENTIAL_STORAGE_KINDS as readonly string[]).includes(value)
  );
}

export const AI_API_KEY_PROVIDERS = [
  "gemini",
  "anthropic",
  "openai",
  "openai-compatible",
] as const;
export type AiApiKeyProvider = (typeof AI_API_KEY_PROVIDERS)[number];

export function isAiApiKeyProvider(value: unknown): value is AiApiKeyProvider {
  return (
    typeof value === "string" &&
    (AI_API_KEY_PROVIDERS as readonly string[]).includes(value)
  );
}

export const AI_HANDOFF_ACTION_KINDS = [
  "ask-in-chat",
  "onboard-starter-pack",
  "run-sweeper",
  "draft-home",
  "combine-conflict",
] as const;
export type AiHandoffActionKind = (typeof AI_HANDOFF_ACTION_KINDS)[number];

export function isAiHandoffActionKind(value: unknown): value is AiHandoffActionKind {
  return (
    typeof value === "string" &&
    (AI_HANDOFF_ACTION_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Safe credential status returned over RPC (`api_keys_never_returned_over_rpc: true`, `D023` §3).
 * Never carries a plaintext API key.
 */
export interface AiCredentialStatus {
  readonly hasApiKey: boolean;
  readonly storageKind: CredentialStorageKind;
  readonly storageBackend?: CredentialStorageKind;
  /** Masked tail hint such as `"••••4f9a"` (never the plaintext secret). */
  readonly keyHint: string | null;
  /** Environment variable name when `storageKind === "env-var-ref"` (e.g. `"GEMINI_API_KEY"`). */
  readonly envVarName?: string | null;
  readonly provider?: AiApiKeyProvider | null;
  readonly updatedAt?: string | null;
}

export interface AiPlaneCapabilities {
  readonly planeA: BackgroundAiPlane;
  readonly planeB: BackgroundAiPlane;
  readonly hostLabel?: string;
  readonly hostBuiltinAvailable: boolean;
  readonly hostAgentAvailable?: boolean;
  readonly hostAgentLabel?: string;
  readonly supportsInlineAsk: boolean;
  readonly supportsInlineSimplify: boolean;
  readonly reason?: string | null;
}

/**
 * Global Background AI settings persisted outside any single vault (`~/.wikiwiz/ai-settings.json`, `D023`).
 */
export interface AiGlobalSettings {
  readonly source: BackgroundAiSource;
  /** Global `Auto-review finished chats` toggle (`auto_review_chats_global_scope: true`). */
  readonly autoReviewFinishedChats: boolean;
  readonly modelId: string | null;
  readonly provider?: AiApiKeyProvider | WikiWizByokProvider | null;
  readonly ollamaBaseUrl?: string;
  readonly ollamaModel?: string | null;
  readonly apiKeyBaseUrl?: string | null;
  readonly apiKeyModel?: string | null;
  readonly credential: AiCredentialStatus;
  readonly capabilities: AiPlaneCapabilities;
  readonly persistencePath?: string;
  readonly updatedAt?: string | null;
}

export interface AiChatHandoffPayload {
  readonly action: AiHandoffActionKind;
  readonly prompt: string;
  readonly label?: string;
  readonly workspacePath?: string;
  readonly skillName?: string;
  readonly citedNodeIds?: readonly string[];
  readonly contextMarkdown?: string;
}

/**
 * Write-only API key save payload (`ai.saveApiKey`). Responses return `AiCredentialStatus` only.
 */
export interface AiSaveApiKeyParams {
  readonly provider: AiApiKeyProvider;
  /** Plaintext secret when storing in an OS vault or session memory; omitted for `"env-var-ref"`. */
  readonly apiKey?: string;
  readonly preferredStorageKind?: Exclude<CredentialStorageKind, "none">;
  readonly envVarName?: string;
}

export interface AiSaveApiKeyResult {
  readonly saved: boolean;
  readonly credential: AiCredentialStatus;
}

export interface AiDeleteApiKeyParams {
  readonly provider?: AiApiKeyProvider;
}

export interface AiDeleteApiKeyResult {
  readonly deleted: boolean;
  readonly credential: AiCredentialStatus;
}

export interface AiGetGlobalSettingsParams {
  readonly workspacePath?: string;
}

export type AiGetGlobalSettingsResult = AiGlobalSettings;

export interface AiUpdateGlobalSettingsParams {
  readonly source?: BackgroundAiSource;
  readonly autoReviewFinishedChats?: boolean;
  readonly modelId?: string | null;
  readonly provider?: AiApiKeyProvider | WikiWizByokProvider | null;
  readonly ollamaBaseUrl?: string;
  readonly ollamaModel?: string | null;
  readonly apiKeyBaseUrl?: string | null;
  readonly apiKeyModel?: string | null;
}

export type AiUpdateGlobalSettingsResult = AiGlobalSettings;

export interface AiTestConnectionParams {
  readonly source?: BackgroundAiSource;
  readonly provider?: AiApiKeyProvider | WikiWizByokProvider;
  readonly baseUrl?: string;
  readonly modelId?: string;
}

export interface AiTestConnectionResult {
  readonly ok: boolean;
  readonly source: BackgroundAiSource;
  readonly planeA?: BackgroundAiPlane;
  readonly planeB?: BackgroundAiPlane;
  readonly latencyMs?: number;
  readonly modelId?: string | null;
  readonly message: string;
  readonly detectedModels?: readonly string[];
}

export interface AiListHostModelsParams {
  readonly source?: BackgroundAiSource;
  /** Only probes local Ollama when explicitly `true` (user-triggered "Detect models", `D014`/`D023`). */
  readonly detectLocalOllama?: boolean;
  readonly ollamaBaseUrl?: string;
}

export interface AiListHostModelsResult {
  readonly source: BackgroundAiSource;
  readonly models: readonly WikiWizAiModelOption[];
  readonly recommendedModelId: string | null;
  readonly networkProbed: boolean;
  readonly message?: string;
}

export interface AiHandoffActionParams {
  readonly action: AiHandoffActionKind;
  readonly workspacePath?: string;
  readonly prompt: string;
  readonly skillName?: string;
  readonly contextMarkdown?: string;
  readonly citedNodeIds?: readonly string[];
  readonly target?: "new" | "current";
}

export interface AiHandoffActionResult {
  readonly dispatched: boolean;
  readonly plane: BackgroundAiPlane;
  readonly mode: "host-agent" | "chat-message" | "clipboard-fallback" | "unsupported";
  readonly message: string;
  readonly copyablePrompt?: string;
}

export interface Sprint15RpcMethodMap {
  "storage.getStatus": {
    readonly params: StorageGetStatusParams;
    readonly result: StorageGetStatusResult;
  };
  "storage.configure": {
    readonly params: StorageConfigureParams;
    readonly result: StorageConfigureResult;
  };
  "storage.moveLocation": {
    readonly params: StorageMoveLocationParams;
    readonly result: StorageMoveLocationResult;
  };
  "storage.syncNow": {
    readonly params: StorageSyncNowParams;
    readonly result: StorageSyncNowResult;
  };
  "changes.listRecent": {
    readonly params: ChangesListRecentParams;
    readonly result: ChangesListRecentResult;
  };
  "changes.undo": {
    readonly params: ChangesUndoParams;
    readonly result: ChangesUndoResult;
  };
  "changes.askNextTime": {
    readonly params: ChangesAskNextTimeParams;
    readonly result: ChangesAskNextTimeResult;
  };
  "approvals.getSettings": {
    readonly params: ApprovalsGetSettingsParams;
    readonly result: ApprovalsGetSettingsResult;
  };
  "approvals.updateSettings": {
    readonly params: ApprovalsUpdateSettingsParams;
    readonly result: ApprovalsUpdateSettingsResult;
  };
  "workspace.setConnectionEdge": {
    readonly params: WorkspaceSetConnectionEdgeParams;
    readonly result: WorkspaceSetConnectionEdgeResult;
  };
  "workspace.rename": {
    readonly params: WorkspaceRenameParams;
    readonly result: WorkspaceRenameResult;
  };
  "workspace.unregister": {
    readonly params: WorkspaceUnregisterParams;
    readonly result: WorkspaceUnregisterResult;
  };
  "workspace.discoverOpenFolders": {
    readonly params: WorkspaceDiscoverOpenFoldersParams;
    readonly result: WorkspaceDiscoverOpenFoldersResult;
  };
  "workspace.pickFolder": {
    readonly params: WorkspacePickFolderParams;
    readonly result: WorkspacePickFolderResult;
  };
  "onboarding.initialize": {
    readonly params: OnboardingInitializeParams;
    readonly result: OnboardingInitializeResult;
  };
  "ai.saveApiKey": {
    readonly params: AiSaveApiKeyParams;
    readonly result: AiSaveApiKeyResult;
  };
  "ai.deleteApiKey": {
    readonly params: AiDeleteApiKeyParams;
    readonly result: AiDeleteApiKeyResult;
  };
  "ai.getGlobalSettings": {
    readonly params: AiGetGlobalSettingsParams;
    readonly result: AiGetGlobalSettingsResult;
  };
  "ai.updateGlobalSettings": {
    readonly params: AiUpdateGlobalSettingsParams;
    readonly result: AiUpdateGlobalSettingsResult;
  };
  "ai.testConnection": {
    readonly params: AiTestConnectionParams;
    readonly result: AiTestConnectionResult;
  };
  "ai.listHostModels": {
    readonly params: AiListHostModelsParams;
    readonly result: AiListHostModelsResult;
  };
  "ai.handoffAction": {
    readonly params: AiHandoffActionParams;
    readonly result: AiHandoffActionResult;
  };
}

export const SPRINT15_PLANNED_RPC_METHODS = [
  STORAGE_GET_STATUS_METHOD,
  STORAGE_CONFIGURE_METHOD,
  STORAGE_MOVE_LOCATION_METHOD,
  STORAGE_SYNC_NOW_METHOD,
  CHANGES_LIST_RECENT_METHOD,
  CHANGES_UNDO_METHOD,
  CHANGES_ASK_NEXT_TIME_METHOD,
  APPROVALS_GET_SETTINGS_METHOD,
  APPROVALS_UPDATE_SETTINGS_METHOD,
  WORKSPACE_SET_CONNECTION_EDGE_METHOD,
  WORKSPACE_RENAME_METHOD,
  WORKSPACE_UNREGISTER_METHOD,
  WORKSPACE_DISCOVER_OPEN_FOLDERS_METHOD,
  WORKSPACE_PICK_FOLDER_METHOD,
  ONBOARDING_INITIALIZE_METHOD,
  AI_SAVE_API_KEY_METHOD,
  AI_DELETE_API_KEY_METHOD,
  AI_GET_GLOBAL_SETTINGS_METHOD,
  AI_UPDATE_GLOBAL_SETTINGS_METHOD,
  AI_TEST_CONNECTION_METHOD,
  AI_LIST_HOST_MODELS_METHOD,
  AI_HANDOFF_ACTION_METHOD,
] as const satisfies readonly (keyof Sprint15RpcMethodMap)[];

export type Sprint15RpcMethod = keyof Sprint15RpcMethodMap;

export function isSprint15RpcMethod(value: unknown): value is Sprint15RpcMethod {
  return (
    typeof value === "string" &&
    (SPRINT15_PLANNED_RPC_METHODS as readonly string[]).includes(value)
  );
}

/** Combined method map covering all 50 live WikiWiz RPCs (`WikiWizRpcMethodMap`). */
export type WikiWizAllRpcMethodMap = WikiWizRpcMethodMap & Sprint15RpcMethodMap;
export type WikiWizAllRpcMethod = keyof WikiWizAllRpcMethodMap;

export interface WikiWizRpcMethodMap extends Sprint15RpcMethodMap {
  "workspace.status": {
    readonly params: WorkspaceStatusParams;
    readonly result: WorkspaceStatusResult;
  };
  "nodes.list": {
    readonly params: NodesListParams;
    readonly result: NodesListResult;
  };
  "nodes.get": {
    readonly params: NodeGetParams;
    readonly result: NodeGetResult;
  };
  "atlas.saveNode": {
    readonly params: AtlasSaveNodeParams;
    readonly result: AtlasSaveNodeResult;
  };
  "proposals.list": {
    readonly params: ProposalsListParams;
    readonly result: ProposalsListResult;
  };
  "proposals.getRevision": {
    readonly params: ProposalsGetRevisionParams;
    readonly result: ProposalsGetRevisionResult;
  };
  "proposals.submit": {
    readonly params: ProposalSubmitParams;
    readonly result: ProposalSubmitResult;
  };
  "proposals.review": {
    readonly params: ProposalReviewParams;
    readonly result: ProposalReviewResult;
  };
  "proposals.draftCombined": {
    readonly params: ProposalsDraftCombinedParams;
    readonly result: ProposalsDraftCombinedResult;
  };
  "proposals.restoreSuperseded": {
    readonly params: ProposalsRestoreSupersededParams;
    readonly result: ProposalsRestoreSupersededResult;
  };
  "graph.impact": {
    readonly params: GraphImpactParams;
    readonly result: GraphImpactResult;
  };
  "context.compile": {
    readonly params: ContextCompileRpcParams;
    readonly result: ContextCompileRpcResult;
  };
  "telemetry.catchUp": {
    readonly params: TelemetryCatchUpParams;
    readonly result: TelemetryCatchUpResult;
  };
  "metabolism.runNow": {
    readonly params: MetabolismRunNowParams;
    readonly result: MetabolismRunNowResult;
  };
  "search.askCited": {
    readonly params: SearchAskCitedParams;
    readonly result: SearchAskCitedResult;
  };
  "prose.simplify": {
    readonly params: ProseSimplifyParams;
    readonly result: ProseSimplifyResult;
  };
  "home.bootstrap": {
    readonly params: HomeBootstrapParams;
    readonly result: HomeBootstrapResult;
  };
  "ai.settings.get": {
    readonly params: AiSettingsGetParams;
    readonly result: AiSettingsGetResult;
  };
  "ai.settings.update": {
    readonly params: AiSettingsUpdateParams;
    readonly result: AiSettingsUpdateResult;
  };
  "onboarding.preview": {
    readonly params: OnboardingPreviewParams;
    readonly result: OnboardingPreviewResult;
  };
  "onboarding.run": {
    readonly params: OnboardingRunParams;
    readonly result: OnboardingRunResult;
  };
  "workspace.configureBoundary": {
    readonly params: WorkspaceConfigureBoundaryParams;
    readonly result: WorkspaceConfigureBoundaryResult;
  };
  "workspace.configurePlanning": {
    readonly params: WorkspaceConfigurePlanningParams;
    readonly result: WorkspaceConfigurePlanningResult;
  };
  "workspace.register": {
    readonly params: WorkspaceRegisterParams;
    readonly result: WorkspaceRegisterResult;
  };
  "workspace.commitWiki": {
    readonly params: WorkspaceCommitWikiParams;
    readonly result: WorkspaceCommitWikiResult;
  };
  "app.checkUpdate": {
    readonly params: AppCheckUpdateParams;
    readonly result: AppCheckUpdateResult;
  };
  "app.updateSettings": {
    readonly params: AppUpdateSettingsParams;
    readonly result: AppUpdateSettingsResult;
  };
  "changes.undoSweep": {
    readonly params: ChangesUndoSweepParams;
    readonly result: ChangesUndoSweepResult;
  };
  "update.apply": {
    readonly params: UpdateApplyParams;
    readonly result: UpdateApplyResult;
  };
  "app.copyText": {
    readonly params: AppCopyTextParams;
    readonly result: AppCopyTextResult;
  };
}

export const WIKIWIZ_RPC_METHODS = [
  "workspace.status",
  "nodes.list",
  "nodes.get",
  "atlas.saveNode",
  "proposals.list",
  PROPOSALS_GET_REVISION_METHOD,
  "proposals.submit",
  "proposals.review",
  PROPOSALS_DRAFT_COMBINED_METHOD,
  PROPOSALS_RESTORE_SUPERSEDED_METHOD,
  "graph.impact",
  "context.compile",
  "telemetry.catchUp",
  "metabolism.runNow",
  "search.askCited",
  "prose.simplify",
  "home.bootstrap",
  "ai.settings.get",
  "ai.settings.update",
  "onboarding.preview",
  "onboarding.run",
  "workspace.configureBoundary",
  "workspace.configurePlanning",
  "workspace.register",
  "workspace.commitWiki",
  "app.checkUpdate",
  "app.updateSettings",
  ...SPRINT15_PLANNED_RPC_METHODS,
  CHANGES_UNDO_SWEEP_METHOD,
  UPDATE_APPLY_METHOD,
  APP_COPY_TEXT_METHOD,
] as const satisfies readonly (keyof WikiWizRpcMethodMap)[];

export type WikiWizRpcMethod = keyof WikiWizRpcMethodMap;

export type WikiWizRpcErrorCode =
  | "BAD_REQUEST"
  | "UNKNOWN_METHOD"
  | "NOT_FOUND"
  | "GOVERNANCE_VIOLATION"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "UNIMPLEMENTED"
  | "INTERNAL_ERROR";

export interface WikiWizRpcErrorPayload {
  readonly code: WikiWizRpcErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface WikiWizRpcRequest<M extends WikiWizRpcMethod = WikiWizRpcMethod> {
  readonly id: string;
  readonly method: M;
  readonly params: WikiWizRpcMethodMap[M]["params"];
}

export interface WikiWizRpcSuccessEnvelope<TResult = unknown> {
  readonly ok: true;
  readonly id: string;
  readonly result: TResult;
}

export interface WikiWizRpcErrorEnvelope {
  readonly ok: false;
  readonly id: string | null;
  readonly error: WikiWizRpcErrorPayload;
}

export type WikiWizRpcResponse<M extends WikiWizRpcMethod = WikiWizRpcMethod> =
  | WikiWizRpcSuccessEnvelope<WikiWizRpcMethodMap[M]["result"]>
  | WikiWizRpcErrorEnvelope;

export function isWikiWizRpcMethod(value: string): value is WikiWizRpcMethod {
  return (WIKIWIZ_RPC_METHODS as readonly string[]).includes(value);
}

export function createRpcSuccessEnvelope<M extends WikiWizRpcMethod>(
  id: string,
  result: WikiWizRpcMethodMap[M]["result"],
): WikiWizRpcSuccessEnvelope<WikiWizRpcMethodMap[M]["result"]> {
  return {
    ok: true,
    id,
    result,
  };
}

export function createRpcErrorEnvelope(
  id: string | null,
  code: WikiWizRpcErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizRpcErrorEnvelope {
  return {
    ok: false,
    id,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export interface HostServiceCallContext {
  readonly signal?: AbortSignal;
}

export type WikiWizHostService = {
  readonly [M in WikiWizRpcMethod]: (
    params: WikiWizRpcMethodMap[M]["params"],
    context: HostServiceCallContext,
  ) => WikiWizRpcMethodMap[M]["result"] | Promise<WikiWizRpcMethodMap[M]["result"]>;
};

/** Optional handler signature map for Wave 2 Sprint 15 services prior to `WOS-138` router promotion. */
export type WikiWizSprint15HostService = {
  readonly [M in Sprint15RpcMethod]?: (
    params: Sprint15RpcMethodMap[M]["params"],
    context: HostServiceCallContext,
  ) => Sprint15RpcMethodMap[M]["result"] | Promise<Sprint15RpcMethodMap[M]["result"]>;
};

// ============================================================================
// Canonical Pull-First Model-Facing Tool Contracts (`D007`, `D013`, Sprint 19 `WOS-201` / `WOS-203`)
// ============================================================================

/**
 * Locked Sprint 19 6-verb model-facing tool surface (`D007` / `D013` / `arch-dsh-plugin-contracts`,
 * `WOS-201` / `WOS-203`). Retires standalone `context_compile` from the agent-advertised surface
 * while keeping `wikiwiz_check({ include_context: true })` and internal `context.compile` RPC.
 */
export const WIKIWIZ_MODEL_FACING_TOOL_NAMES = [
  "wikiwiz_search",
  "node_read",
  "graph_impact",
  "wikiwiz_check",
  "wikiwiz_capture",
  "proposals_submit",
] as const;

export type WikiWizModelFacingToolName = (typeof WIKIWIZ_MODEL_FACING_TOOL_NAMES)[number];

export function isWikiWizModelFacingToolName(
  value: unknown,
): value is WikiWizModelFacingToolName {
  return (
    typeof value === "string" &&
    (WIKIWIZ_MODEL_FACING_TOOL_NAMES as readonly string[]).includes(value)
  );
}

/**
 * Model-facing tool names retired from MCP/DSH tool advertisement in Sprint 19 (`WOS-201` / `WOS-203`).
 * `context.compile` remains an internal core/RPC engine method invoked by `wikiwiz_check({ include_context: true })`.
 */
export const WIKIWIZ_RETIRED_MODEL_TOOL_NAMES = ["context_compile"] as const;

export type WikiWizRetiredModelToolName = (typeof WIKIWIZ_RETIRED_MODEL_TOOL_NAMES)[number];

export function isWikiWizRetiredModelToolName(
  value: unknown,
): value is WikiWizRetiredModelToolName {
  return (
    typeof value === "string" &&
    (WIKIWIZ_RETIRED_MODEL_TOOL_NAMES as readonly string[]).includes(value)
  );
}

/**
 * Canonical 6-verb model-facing tool registry (`D007` / `D013` / `arch-dsh-plugin-contracts`,
 * `WOS-201` / `WOS-203`). Retires standalone `context_compile` from the agent-advertised surface
 * while keeping `wikiwiz_check({ include_context: true })` and internal `context.compile` RPC.
 */
export const WIKIWIZ_CANONICAL_TOOL_NAMES = WIKIWIZ_MODEL_FACING_TOOL_NAMES;

export type WikiWizCanonicalToolName = (typeof WIKIWIZ_CANONICAL_TOOL_NAMES)[number];

export function isWikiWizCanonicalToolName(value: unknown): value is WikiWizCanonicalToolName {
  return (
    typeof value === "string" &&
    (WIKIWIZ_CANONICAL_TOOL_NAMES as readonly string[]).includes(value)
  );
}

export interface ContextCompileToolArgs {
  readonly scopes: readonly string[];
  readonly audience_posture?: AudiencePosture;
  readonly token_budget?: number;
  readonly query_text?: string;
  readonly allowed_deliveries?: readonly DeliveryState[];
  readonly include_exploratory?: boolean;
  readonly max_causal_hops?: 1 | 2;
  readonly work_ref?: string;
  readonly workspace_path?: string;
}

export interface ContextCompileToolOutput {
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly audiencePosture: AudiencePosture;
  readonly tokensUsed: number;
  readonly tokenBudget: number;
  readonly governingHitCount: number;
  readonly contextMiss: boolean;
  readonly includedNodeIds: readonly string[];
  readonly tombstoneLines: readonly string[];
  readonly renderedMarkdown: string;
  readonly truncatedForPruner: boolean;
}

export const CONTEXT_COMPILE_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  scopes: {
    type: "array",
    required: true,
    items: { type: "string" },
    description:
      'One or more task scope selectors to compile for, e.g. ["path:packages/core/**", "domain:context"].',
  },
  audience_posture: {
    type: "string",
    enum: AUDIENCE_POSTURE_VALUES,
    description:
      'Caller posture: "builder" (default), "critic", or "external-claims" (locks delivery to shipped).',
  },
  token_budget: {
    type: "integer",
    description: "Positive maximum tokens across tombstones, sections, and node entries (defaults to 6000).",
  },
  query_text: {
    type: "string",
    description: "Optional natural-language task summary used for Stage 4 FTS5 semantic margin fill.",
  },
  allowed_deliveries: {
    type: "array",
    items: { type: "string", enum: DELIVERY_STATES },
    description: 'Optional delivery filter, e.g. ["shipped", "in-progress"].',
  },
  include_exploratory: {
    type: "boolean",
    description: "Whether Stage 4 may include isolated exploratory notes (defaults per posture; false under external-claims).",
  },
  max_causal_hops: {
    type: "integer",
    enum: [1, 2],
    description: "Causal upstream hop limit for Stage 3 (1 or 2; defaults to 2).",
  },
  work_ref: {
    type: "string",
    description:
      'Optional external tracker work reference, e.g. "github://org/repo/issues/42", "jira://ENG-12", or "linear://TEAM-5".',
  },
  workspace_path: {
    type: "string",
    description: "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
} as const;

/** Safe character budget per `node_read` `L2` page keeping total render comfortably under the 8,192-char pruner ceiling. */
export const NODE_READ_L2_MAX_CHARS = 7500 as const;

export interface NodeReadCriticalEdgeSummary {
  readonly kind: string;
  readonly targetId: string;
  readonly direction: "outbound" | "inbound";
}

export interface NodeReadEdgeSummary {
  readonly outboundCount: number;
  readonly inboundCount: number;
  readonly criticalEdges?: readonly NodeReadCriticalEdgeSummary[];
}

export interface NodeReadToolArgs {
  readonly node_id: string;
  readonly resolution?: ResolutionTier;
  /** Optional non-negative character offset for paginated `L2` reads (defaults to `0`, `WOS-201` / `WOS-203`). */
  readonly offset?: number;
  readonly workspace_path?: string;
}

export interface NodeReadToolOutput {
  readonly found: boolean;
  readonly nodeId: string;
  readonly resolution: ResolutionTier;
  readonly title?: string;
  readonly type?: NodeType;
  readonly status?: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly governanceZone?: GovernanceZone;
  readonly scopes?: readonly ScopeSelector[];
  readonly invariants?: NodeInvariants;
  readonly outboundEdges?: readonly GraphEdgeRecord[];
  readonly inboundEdges?: readonly GraphEdgeRecord[];
  /** Compact edge counts & critical edges summary avoiding noisy full edge lists (`WOS-201` / `WOS-203`). */
  readonly edgeSummary?: NodeReadEdgeSummary;
  /** Optional `L1` section outline headings extracted from the canonical Markdown (`WOS-201` / `WOS-203`). */
  readonly sectionHeadings?: readonly string[];
  readonly content?: string;
  readonly tokens?: number;
  /** Next character offset when `L2` content continues past this page, or `null` at EOF (`WOS-201` / `WOS-203`). */
  readonly nextOffset?: number | null;
  /** Total character length of the underlying `L2` Markdown document (`WOS-201` / `WOS-203`). */
  readonly totalChars?: number;
}

export const NODE_READ_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  node_id: {
    type: "string",
    required: true,
    description: 'Canonical WikiWiz node ID, e.g. "D003-tiered-epistemic-governance".',
  },
  resolution: {
    type: "string",
    enum: RESOLUTION_TIERS,
    description:
      'Disclosure tier: "L0" (~30-token signature), "L1" (~200-token digest), or "L2" (full Markdown). Defaults to "L2".',
  },
  offset: {
    type: "integer",
    description:
      "Optional character offset (defaults to 0) for paginated L2 reads of long documents without truncation.",
  },
  workspace_path: {
    type: "string",
    description: "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
} as const;

export const NODE_READ_TOOL_OUTPUT_SCHEMA: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    found: { type: "boolean" },
    nodeId: { type: "string" },
    resolution: { type: "string", enum: RESOLUTION_TIERS },
    title: { type: "string" },
    type: { type: "string" },
    status: { type: "string" },
    delivery: { type: "string" },
    governanceZone: { type: "string", enum: ["autonomous-agent", "human-ratified"] },
    scopes: { type: "array", items: { type: "string" } },
    invariants: { type: "object" },
    outboundEdges: {
      type: "array",
      items: {
        type: "object",
        properties: {
          sourceId: { type: "string" },
          verb: { type: "string" },
          targetId: { type: "string" },
          isExternalUri: { type: "boolean" },
          ordinal: { type: "integer" },
        },
        required: ["sourceId", "verb", "targetId", "isExternalUri", "ordinal"],
        additionalProperties: false,
      },
    },
    inboundEdges: {
      type: "array",
      items: {
        type: "object",
        properties: {
          sourceId: { type: "string" },
          verb: { type: "string" },
          targetId: { type: "string" },
          isExternalUri: { type: "boolean" },
          ordinal: { type: "integer" },
        },
        required: ["sourceId", "verb", "targetId", "isExternalUri", "ordinal"],
        additionalProperties: false,
      },
    },
    edgeSummary: {
      type: "object",
      properties: {
        outboundCount: { type: "integer" },
        inboundCount: { type: "integer" },
        criticalEdges: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string" },
              targetId: { type: "string" },
              direction: { type: "string", enum: ["outbound", "inbound"] },
            },
            required: ["kind", "targetId", "direction"],
            additionalProperties: false,
          },
        },
      },
      required: ["outboundCount", "inboundCount"],
      additionalProperties: false,
    },
    sectionHeadings: { type: "array", items: { type: "string" } },
    content: { type: "string" },
    tokens: { type: "integer" },
    nextOffset: { oneOf: [{ type: "integer" }, { type: "null" }] },
    totalChars: { type: "integer" },
  },
  required: ["found", "nodeId", "resolution"],
  additionalProperties: false,
} as const;

export interface GraphImpactToolArgs {
  readonly focal_node_id?: string;
  readonly max_hops?: 1 | 2 | 3;
  readonly workspace_path?: string;
}

export type GraphImpactToolOutput = GraphImpactResult;

export const GRAPH_IMPACT_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  focal_node_id: {
    type: "string",
    description:
      "Optional focal root node ID. When set, the graph is restricted to nodes within `max_hops` typed edges of that node.",
  },
  max_hops: {
    type: "integer",
    enum: [1, 2, 3],
    description: "Neighborhood radius when `focal_node_id` is set (1, 2, or 3; defaults to 2).",
  },
  workspace_path: {
    type: "string",
    description: "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
} as const;

export interface ProposalsSubmitToolArgs {
  readonly operation: ProposalSubmission["operation"];
  readonly target_node_id: string;
  readonly supersedes_node_id?: string;
  readonly candidate_node_type: NodeType;
  readonly candidate_epistemic_status: EpistemicStatus;
  readonly target_relative_path: string;
  readonly proposed_markdown: string;
  readonly rationale: string;
  readonly producer_id?: string;
  readonly model_tier?: ProposalProducerTier;
  readonly confidence?: number;
  readonly scopes?: readonly string[];
  readonly provenance_refs?: readonly ProvenanceRef[];
  readonly base_content_sha256?: string;
  /** Optional concise 1–2 sentence plain-English change summary (`D020` §1). */
  readonly summary?: string;
  /** Optional 1–2 short plain-English downstream consequence points (`D020` §1). */
  readonly implications?: readonly string[];
  /** Optional verbatim quote from the human's chat message for `D019` §3 verification. */
  readonly user_directed_quote?: string;
  /** Short alias for `user_directed_quote`. */
  readonly user_quote?: string;
  /** Optional pending proposal IDs on the same `target_node_id` superseded by this combined draft. */
  readonly replaces_proposal_ids?: readonly string[];
  readonly workspace_path?: string;
}

export interface ProposalsSubmitToolOutput {
  readonly proposalId: string;
  readonly status: ProposalStatus;
  readonly fingerprintSha256: string;
  readonly targetNodeId: string;
  readonly targetRelativePath: string;
  readonly routingTier?: RoutingTier;
  readonly transcriptVerified?: boolean;
  readonly changeId?: string;
  readonly escalationNote?: string;
  readonly supersededProposalIds?: readonly string[];
}

export const PROPOSALS_SUBMIT_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  operation: {
    type: "string",
    required: true,
    enum: PROPOSAL_OPERATIONS,
    description:
      'Proposed change: "create-node", "patch-node", "supersede-node", "flag-needs-review", or "archive-node".',
  },
  target_node_id: {
    type: "string",
    required: true,
    description: "Node ID being created, patched, superseded, flagged, or archived.",
  },
  supersedes_node_id: {
    type: "string",
    description: 'Older node ID replaced by this proposal (required when operation is "supersede-node").',
  },
  candidate_node_type: {
    type: "string",
    required: true,
    enum: NODE_TYPES,
    description: "Canonical node type of the proposed node.",
  },
  candidate_epistemic_status: {
    type: "string",
    required: true,
    enum: EPISTEMIC_STATUSES,
    description:
      "Proposed epistemic status. Staged proposals are never auto-promoted; a human ratifies active-truth / ratified-decision.",
  },
  target_relative_path: {
    type: "string",
    required: true,
    description: 'Vault-relative Markdown path, e.g. "wiki/landmines/landmine-sqlite-dqs.md".',
  },
  proposed_markdown: {
    type: "string",
    required: true,
    description: "Complete proposed Markdown document (frontmatter + body) for Inbox preview and ratification.",
  },
  rationale: {
    type: "string",
    required: true,
    description: "Why this Context Diff is proposed; shown to the human reviewer.",
  },
  producer_id: {
    type: "string",
    description: "Producer identity (defaults to the active session identifier).",
  },
  model_tier: {
    type: "string",
    enum: PROPOSAL_PRODUCER_TIERS,
    description: 'Cognitive posture of the producer ("economy" default, "frontier", or "human").',
  },
  confidence: {
    type: "number",
    description: "Optional confidence score in [0.0, 1.0].",
  },
  scopes: {
    type: "array",
    items: { type: "string" },
    description: 'Governed scopes covered by the change, e.g. ["path:packages/runtime/**"].',
  },
  provenance_refs: {
    type: "array",
    items: {
      type: "object",
      properties: {
        uri: { type: "string" },
        kind: { type: "string", enum: PROVENANCE_REF_KINDS },
        excerpt: { type: "string" },
      },
      required: ["uri", "kind"],
      additionalProperties: false,
    },
    description: "Supporting execution receipts (work-ref / git-commit / session URIs).",
  },
  base_content_sha256: {
    type: "string",
    description: "Optional 64-char SHA-256 hex digest of the existing target Markdown for optimistic CAS conflict detection.",
  },
  summary: {
    type: "string",
    description: "Optional 1-2 crisp plain-English sentences describing what is changing (without repeating the doc title).",
  },
  implications: {
    type: "array",
    items: { type: "string" },
    description: "Optional 1-2 short plain-English downstream consequence points for the Inbox brief.",
  },
  user_directed_quote: {
    type: "string",
    description: "Optional verbatim quote from the human's message when explicitly asked in chat to make this update.",
  },
  replaces_proposal_ids: {
    type: "array",
    items: { type: "string" },
    description:
      "Optional pending proposal IDs on the same target_node_id superseded by this combined draft; retired automatically when staged.",
  },
  workspace_path: {
    type: "string",
    description: "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
} as const;

export const WIKIWIZ_SEARCH_DEFAULT_LIMIT = 8 as const;
export const WIKIWIZ_SEARCH_MAX_LIMIT = 20 as const;
export const WIKIWIZ_SEARCH_HIT_MAX_LINES = 2 as const;

export interface WikiWizSearchToolArgs {
  readonly query: string;
  readonly scopes?: readonly string[];
  readonly types?: readonly NodeType[];
  readonly limit?: number;
  /** When `true`, include `archived` and `superseded` nodes (defaults to `false`, `WOS-201` / `WOS-204`). */
  readonly include_retired?: boolean;
  readonly workspace_path?: string;
}

export interface WikiWizSearchHit {
  readonly nodeId: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  readonly scopes: readonly ScopeSelector[];
  readonly summary: string;
  readonly score: number;
  /** Directional 1-hop cross-vault provenance (`D021` §3, `WOS-132` / `WOS-137`). */
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

export interface WikiWizSearchToolOutput {
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly query: string;
  readonly totalHits: number;
  readonly hits: readonly WikiWizSearchHit[];
  /** Supersession tombstones surfaced when a query matches a superseded node (`WOS-201` / `WOS-204`). */
  readonly tombstones?: readonly SearchTombstoneNotice[];
  readonly renderedText: string;
}

export function formatWikiWizSearchHitLines(hit: WikiWizSearchHit): string {
  const deliverySuffix = hit.delivery ? ` | ${hit.delivery}` : "";
  const scopePreview =
    hit.scopes.length > 0 ? ` · scopes: ${hit.scopes.slice(0, 3).join(", ")}` : "";
  const headerLine =
    `- \`${hit.nodeId}\` [${hit.type} | ${hit.status}${deliverySuffix}] ${hit.navTitle ?? hit.title}${scopePreview}`
      .replace(/\s+/gu, " ")
      .trim();
  const cleanSummary = hit.summary.replace(/\s+/gu, " ").trim().slice(0, 180);
  return cleanSummary.length > 0 ? `${headerLine}\n  ${cleanSummary}` : headerLine;
}

export const WIKIWIZ_SEARCH_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  query: {
    type: "string",
    required: true,
    description:
      "Non-empty search keywords or natural-language question for fast pull discovery across canonical WikiWiz docs.",
  },
  scopes: {
    type: "array",
    items: { type: "string" },
    description:
      'Optional scope filters such as ["path:packages/core/**", "domain:architecture", "surface:dsh-web-gui"].',
  },
  types: {
    type: "array",
    items: { type: "string", enum: NODE_TYPES },
    description: 'Optional document type filter, e.g. ["landmine", "decision", "spec"].',
  },
  limit: {
    type: "integer",
    description: `Maximum compact 2-line hits to return (1..${WIKIWIZ_SEARCH_MAX_LIMIT}, default ${WIKIWIZ_SEARCH_DEFAULT_LIMIT}).`,
  },
  include_retired: {
    type: "boolean",
    description:
      "When true, include archived and superseded documents in search results (defaults to false).",
  },
  workspace_path: {
    type: "string",
    description: "Optional absolute WikiWiz workspace root override.",
  },
} as const;

export const WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    workspaceId: { type: "string" },
    sourceRef: { type: "string" },
    commitSha: { oneOf: [{ type: "string" }, { type: "null" }] },
    query: { type: "string" },
    totalHits: { type: "integer" },
    hits: {
      type: "array",
      items: {
        type: "object",
        properties: {
          nodeId: { type: "string" },
          title: { type: "string" },
          navTitle: { type: "string" },
          type: { type: "string", enum: NODE_TYPES },
          status: { type: "string" },
          delivery: { type: "string" },
          scopes: { type: "array", items: { type: "string" } },
          summary: { type: "string" },
          score: { type: "number" },
          owningWorkspaceId: { type: "string" },
          owningWorkspaceName: { type: "string" },
          owningWorkspacePath: { type: "string" },
          isLocal: { type: "boolean" },
        },
        required: ["nodeId", "title", "type", "status", "scopes", "summary", "score"],
        additionalProperties: false,
      },
    },
    tombstones: {
      type: "array",
      items: {
        type: "object",
        properties: {
          supersededNodeId: { type: "string" },
          supersededByNodeId: { type: "string" },
          notice: { type: "string" },
        },
        required: ["supersededNodeId", "supersededByNodeId", "notice"],
        additionalProperties: false,
      },
    },
    renderedText: { type: "string" },
  },
  required: ["workspaceId", "sourceRef", "commitSha", "query", "totalHits", "hits", "renderedText"],
  additionalProperties: false,
} as const;

export const WIKIWIZ_CHECK_STATUSES = ["clear", "review-constraints"] as const;
export type WikiWizCheckStatus = (typeof WIKIWIZ_CHECK_STATUSES)[number];

export function isWikiWizCheckStatus(value: unknown): value is WikiWizCheckStatus {
  return (
    typeof value === "string" &&
    (WIKIWIZ_CHECK_STATUSES as readonly string[]).includes(value)
  );
}

export const WIKIWIZ_CHECK_CONSTRAINT_KINDS = [
  "landmine",
  "ratified-decision",
  "invariant",
  "killed-approach",
  "spec",
] as const;

export type WikiWizCheckConstraintKind = (typeof WIKIWIZ_CHECK_CONSTRAINT_KINDS)[number];

/** Token budget for `wikiwiz_check({ include_context: true })` keeping combined output safely under the 8k pruner ceiling. */
export const WIKIWIZ_CHECK_INCLUDE_CONTEXT_TOKEN_BUDGET = 1800 as const;

/** Verification postures supported by `wikiwiz_check` (`WOS-201` / `WOS-203`). */
export const WIKIWIZ_CHECK_POSTURES = ["builder", "external-claims"] as const;
export type WikiWizCheckPosture = (typeof WIKIWIZ_CHECK_POSTURES)[number];

export function isWikiWizCheckPosture(value: unknown): value is WikiWizCheckPosture {
  return (
    typeof value === "string" &&
    (WIKIWIZ_CHECK_POSTURES as readonly string[]).includes(value)
  );
}

/** Ranked compaction modes reported by `wikiwiz_check` when keeping checklist + context under 8,000 chars. */
export const WIKIWIZ_CHECK_RANKED_COMPACTION_MODES = [
  "full",
  "tiered-tail",
  "ids-only",
] as const;
export type WikiWizCheckRankedCompactionMode =
  (typeof WIKIWIZ_CHECK_RANKED_COMPACTION_MODES)[number];

export interface WikiWizCheckToolArgs {
  readonly paths?: readonly string[];
  readonly scopes?: readonly string[];
  readonly plan_summary: string;
  readonly changes_summary?: string;
  /** When `true`, compiles a bounded ~1,800-token contextual brief alongside the checklist (`WOS-201` / `WOS-203`). */
  readonly include_context?: boolean;
  /** Optional verification posture (`"builder"` default; `"external-claims"` restricts specs/context to `delivery: "shipped"`). */
  readonly posture?: WikiWizCheckPosture;
  readonly workspace_path?: string;
}

export interface WikiWizCheckConstraintItem {
  readonly nodeId: string;
  readonly title: string;
  readonly kind: WikiWizCheckConstraintKind;
  readonly matchedScopes: readonly ScopeSelector[];
  readonly invariants: NodeInvariants;
  readonly summary: string;
}

export const WIKIWIZ_CHECK_RELATED_DOC_MATCH_REASONS = [
  "scope",
  "keyword",
  "both",
] as const;

export type WikiWizCheckRelatedDocMatchReason =
  (typeof WIKIWIZ_CHECK_RELATED_DOC_MATCH_REASONS)[number];

/**
 * Non-blocking canonical document recalled by `wikiwiz_check` (`D015`) so edits affecting
 * `architecture`, `playbook`, `vision`, `strategic-bet`, `principle`, or `home` docs surface
 * doc-sync reminders without adding blocking `PreToolUse` edit friction (`D008`).
 */
export interface WikiWizCheckRelatedDocItem {
  readonly nodeId: string;
  readonly title: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly matchedBy: WikiWizCheckRelatedDocMatchReason;
  readonly summary: string;
}

export interface WikiWizCheckToolOutput {
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly status: WikiWizCheckStatus;
  readonly checkedPaths: readonly string[];
  readonly resolvedScopes: readonly ScopeSelector[];
  readonly constraints: readonly WikiWizCheckConstraintItem[];
  readonly relatedDocs?: readonly WikiWizCheckRelatedDocItem[];
  readonly tombstones: readonly string[];
  readonly llmNotes?: readonly string[];
  readonly checklistMarkdown: string;
  /** `true` when zero governing nodes matched and a Context Miss was recorded in `telemetry.sqlite` (`WOS-201` / `WOS-203`). */
  readonly contextMissRecorded?: boolean;
  /** Optional bounded compiled context Markdown included when `include_context: true` (`WOS-201` / `WOS-203`). */
  readonly includedContextMarkdown?: string;
  /** Diagnostic reporting how checklist compaction preserved priority constraints under the 8k pruner ceiling. */
  readonly rankedCompactionMode?: WikiWizCheckRankedCompactionMode;
  /** Number of lower-priority tail constraints compacted to IDs-only while top-ranked constraints retained summaries. */
  readonly compactedTailCount?: number;
}

export const WIKIWIZ_CHECK_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  paths: {
    type: "array",
    items: { type: "string" },
    description:
      'Optional workspace-relative file or directory paths planned or modified (e.g. ["packages/runtime/src/index.ts"]). Provide at least one of `paths` or `scopes`.',
  },
  scopes: {
    type: "array",
    items: { type: "string" },
    description:
      'Optional scope selectors to audit before exact file paths are finalized (e.g. ["domain:ui-architecture", "surface:dsh-web-gui", "path:packages/ui/**"]). Provide at least one of `paths` or `scopes`.',
  },
  plan_summary: {
    type: "string",
    required: true,
    description:
      "Non-empty concise summary of the proposed fix, architecture/UX recommendation, implementation plan, or ticket scope to verify.",
  },
  changes_summary: {
    type: "string",
    description: "Optional summary of concrete code/doc edits already made before task completion.",
  },
  include_context: {
    type: "boolean",
    description:
      "When true, compiles a bounded ~1,800-token contextual brief (8k-pruner-safe) alongside the guardrail checklist. Defaults to false.",
  },
  posture: {
    type: "string",
    enum: WIKIWIZ_CHECK_POSTURES,
    description:
      'Verification posture: "builder" (default) or "external-claims" (restricts specs/context to delivery: shipped).',
  },
  workspace_path: {
    type: "string",
    description: "Optional absolute WikiWiz workspace root override.",
  },
} as const;

export const WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    workspaceId: { type: "string" },
    sourceRef: { type: "string" },
    commitSha: { oneOf: [{ type: "string" }, { type: "null" }] },
    status: { type: "string", enum: WIKIWIZ_CHECK_STATUSES },
    checkedPaths: { type: "array", items: { type: "string" } },
    resolvedScopes: { type: "array", items: { type: "string" } },
    constraints: {
      type: "array",
      items: {
        type: "object",
        properties: {
          nodeId: { type: "string" },
          title: { type: "string" },
          kind: { type: "string", enum: WIKIWIZ_CHECK_CONSTRAINT_KINDS },
          matchedScopes: { type: "array", items: { type: "string" } },
          invariants: { type: "object", additionalProperties: true },
          summary: { type: "string" },
        },
        required: ["nodeId", "title", "kind", "matchedScopes", "invariants", "summary"],
        additionalProperties: false,
      },
    },
    relatedDocs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          nodeId: { type: "string" },
          title: { type: "string" },
          type: { type: "string", enum: NODE_TYPES },
          status: { type: "string", enum: EPISTEMIC_STATUSES },
          matchedBy: { type: "string", enum: WIKIWIZ_CHECK_RELATED_DOC_MATCH_REASONS },
          summary: { type: "string" },
        },
        required: ["nodeId", "title", "type", "status", "matchedBy", "summary"],
        additionalProperties: false,
      },
    },
    tombstones: { type: "array", items: { type: "string" } },
    llmNotes: { type: "array", items: { type: "string" } },
    checklistMarkdown: { type: "string" },
    contextMissRecorded: { type: "boolean" },
    includedContextMarkdown: { type: "string" },
    rankedCompactionMode: { type: "string", enum: WIKIWIZ_CHECK_RANKED_COMPACTION_MODES },
    compactedTailCount: { type: "integer" },
  },
  required: [
    "workspaceId",
    "sourceRef",
    "commitSha",
    "status",
    "checkedPaths",
    "resolvedScopes",
    "constraints",
    "tombstones",
    "checklistMarkdown",
  ],
  additionalProperties: false,
} as const;

export const WIKIWIZ_CAPTURE_KINDS = [
  "decision-hint",
  "design-research",
  "landmine-trap",
  "working-note",
] as const;

export type WikiWizCaptureKind = (typeof WIKIWIZ_CAPTURE_KINDS)[number];

export function isWikiWizCaptureKind(value: unknown): value is WikiWizCaptureKind {
  return (
    typeof value === "string" &&
    (WIKIWIZ_CAPTURE_KINDS as readonly string[]).includes(value)
  );
}

export const WIKIWIZ_CAPTURE_OUTCOMES = [
  "saved-exploratory-note",
  "staged-proposal",
] as const;

export type WikiWizCaptureOutcome = (typeof WIKIWIZ_CAPTURE_OUTCOMES)[number];

export interface WikiWizCaptureToolArgs {
  readonly title: string;
  readonly summary: string;
  readonly kind: WikiWizCaptureKind;
  readonly scopes?: readonly string[];
  readonly target_node_id?: string;
  /** Optional verbatim quote from the human's chat message for `D019` §3 verification. */
  readonly user_directed_quote?: string;
  /** Short alias for `user_directed_quote`. */
  readonly user_quote?: string;
  readonly workspace_path?: string;
}

export interface WikiWizCaptureToolOutput {
  readonly workspaceId: string;
  readonly outcome: WikiWizCaptureOutcome;
  readonly kind: WikiWizCaptureKind;
  readonly nodeId: string;
  readonly relativePath: string;
  readonly proposalId?: string;
  readonly status: EpistemicStatus | ProposalStatus;
  readonly summaryLine: string;
  readonly routingTier?: RoutingTier;
  readonly transcriptVerified?: boolean;
  readonly changeId?: string;
  readonly escalationNote?: string;
}

export const WIKIWIZ_CAPTURE_TOOL_PARAMETERS: WikiWizAuthorParameterMap = {
  title: {
    type: "string",
    required: true,
    description: "Non-empty concise plain-English title of the human steering, design insight, or trap.",
  },
  summary: {
    type: "string",
    required: true,
    description: "Non-empty clear plain-English explanation of what was decided, learned, or falsified and why.",
  },
  kind: {
    type: "string",
    required: true,
    enum: WIKIWIZ_CAPTURE_KINDS,
    description:
      'Capture category: "decision-hint", "design-research", "landmine-trap", or "working-note".',
  },
  scopes: {
    type: "array",
    items: { type: "string" },
    description: 'Optional governed scopes, e.g. ["domain:design", "path:packages/runtime/**"].',
  },
  target_node_id: {
    type: "string",
    description:
      "Optional existing canonical node ID to stage a clean `patch-node` proposal against (`D003` safe).",
  },
  user_directed_quote: {
    type: "string",
    description:
      "Optional verbatim quote from the human's message when explicitly directed in chat to record this update.",
  },
  workspace_path: {
    type: "string",
    description: "Optional absolute WikiWiz workspace root override.",
  },
} as const;

export const WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    workspaceId: { type: "string" },
    outcome: { type: "string", enum: WIKIWIZ_CAPTURE_OUTCOMES },
    kind: { type: "string", enum: WIKIWIZ_CAPTURE_KINDS },
    nodeId: { type: "string" },
    relativePath: { type: "string" },
    proposalId: { type: "string" },
    status: { type: "string" },
    summaryLine: { type: "string" },
    routingTier: { type: "string", enum: ["scratch", "auto-saved", "inbox"] },
    transcriptVerified: { type: "boolean" },
    changeId: { type: "string" },
    escalationNote: { type: "string" },
  },
  required: ["workspaceId", "outcome", "kind", "nodeId", "relativePath", "status", "summaryLine"],
  additionalProperties: false,
} as const;

// ============================================================================
// Host-Neutral Tool Execution Contracts (`WikiWizToolDefinition` / `WikiWizToolResult`)
// ============================================================================

export interface WikiWizToolTextBlock {
  readonly type: "text";
  readonly text: string;
}

export interface WikiWizToolCallContext {
  readonly signal?: AbortSignal;
  /** Session identifier used to persist `SessionGuardrailLedger` coverage in `.wikiwiz/telemetry.sqlite`. */
  readonly sessionId?: string;
  /** Default workspace path when `args.workspace_path` is omitted. */
  readonly workspacePath?: string;
  /** Calling harness surface (`"dsh"`, `"claude-code"`, `"cursor"`, `"codex"`, `"antigravity"`, `"generic"`). */
  readonly harness?: PreToolUseHarness;
  /** Default producer ID recorded on staged proposals (`proposals_submit` / `wikiwiz_capture`). */
  readonly producerId?: string;
  /** Default cognitive model tier (`"frontier" | "economy" | "human"`). */
  readonly modelTier?: ProposalProducerTier;
}

export interface WikiWizToolResult<TValue = unknown> {
  readonly isError?: boolean;
  readonly value: TValue;
  readonly content: readonly WikiWizToolTextBlock[];
  readonly renderedMarkdown: string;
  readonly prunerBudget: ToolPrunerBudgetReport;
}

export interface WikiWizToolDefinition<
  TArgs = Record<string, unknown>,
  TValue = unknown,
> {
  readonly name: WikiWizCanonicalToolName;
  readonly description: string;
  readonly inputSchema: WikiWizJsonSchemaNode;
  readonly outputSchema: WikiWizJsonSchemaNode;
  readonly readOnlyHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly timeoutMs?: number;
  isConcurrencySafe?(args: TArgs): boolean;
  renderResult(args: TArgs, value: TValue): readonly WikiWizToolTextBlock[];
  execute(
    args: TArgs,
    context: WikiWizToolCallContext,
  ): Promise<WikiWizToolResult<TValue>> | WikiWizToolResult<TValue>;
}

// ============================================================================
// Cross-Harness `PreToolUse` Guardrail Contracts (`D008`, `D012`, `D013`)
// ============================================================================

export const PRE_TOOL_USE_HARNESSES = [
  "dsh",
  "claude-code",
  "cursor",
  "codex",
  "antigravity",
  "grok-build",
  "vscode",
  "windsurf",
  "kiro",
  "cline",
  "generic",
] as const;

export type PreToolUseHarness = (typeof PRE_TOOL_USE_HARNESSES)[number];

export function isPreToolUseHarness(value: unknown): value is PreToolUseHarness {
  return (
    typeof value === "string" &&
    (PRE_TOOL_USE_HARNESSES as readonly string[]).includes(value)
  );
}

export type GuardedGitBashAction =
  | "git commit"
  | "git merge"
  | "git push"
  | "gh pr create";

export function detectGuardedGitBashAction(command: string): GuardedGitBashAction | null {
  if (typeof command !== "string" || command.trim().length === 0) {
    return null;
  }
  const strippedQuotes = command
    .replace(/'[^']*'/gu, "''")
    .replace(/"(?:\\.|[^"\\])*"/gu, '""');

  const segments = strippedQuotes.split(/(?:&&|\|\||;|\r?\n|\|)/u);
  for (const rawSeg of segments) {
    const seg = rawSeg
      .trim()
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/u, "")
      .replace(/^(?:env|command|sudo)\s+/u, "")
      .trim();
    if (seg.length === 0 || seg.startsWith("#")) {
      continue;
    }
    if (/^gh\s+pr\s+create(?:\s|$)/u.test(seg)) {
      return "gh pr create";
    }
    const gitSubcommand = /^git(?:\s+(?:-[Cc]\s+\S+|--[a-z-]+(?:=\S+)?))*\s+([a-z-]+)(?:\s|$)/u.exec(
      seg,
    );
    const sub = gitSubcommand?.[1];
    if (sub === "commit") {
      return "git commit";
    }
    if (sub === "merge") {
      return "git merge";
    }
    if (sub === "push") {
      return "git push";
    }
  }
  return null;
}

export type PreToolCallCategory =
  | "file-mutation"
  | "shell-command"
  | "tracker-issue-create"
  | "guardrail-inspection"
  | "other";

export interface NormalizedPreToolCall {
  readonly harness: PreToolUseHarness;
  readonly sessionId: string;
  readonly toolName: string;
  readonly category: PreToolCallCategory;
  readonly workspacePath?: string;
  readonly cwd?: string;
  /** Target file paths extracted from Edit/Write/MultiEdit/NotebookEdit/replace_file_content/write_to_file calls. */
  readonly targetPaths: readonly string[];
  /** Shell command string extracted from Bash/RunCommand/run_command/bash calls. */
  readonly command?: string;
  /** Detected commit/merge/push/PR action when `category === "shell-command"`. */
  readonly gitAction?: GuardedGitBashAction | null;
  /** Normalized key-value tool arguments object. */
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface PreExecuteGuardrailPreview {
  readonly nodeId: string;
  readonly kind: WikiWizCheckConstraintKind | NodeType;
  readonly title: string;
  readonly summary?: string;
  readonly invariants?: Readonly<Record<string, unknown>>;
}

export type PreToolGuardrailDenialCode =
  | "WIKIWIZ_CHECK_REQUIRED"
  | "WIKIWIZ_POST_EDIT_CHECK_REQUIRED"
  | "WIKIWIZ_TWO_HORIZON_READ_REQUIRED";

export type PreToolGuardrailTrigger =
  | "file-mutation"
  | "git-operation"
  | "two-horizon-tracker";

export type PreToolGuardrailDecision =
  | {
      readonly kind: "allow";
      readonly sessionKey: string;
      readonly workspaceId?: string;
      /** Set when allowing due to fail-open safety (`D008`: non-WikiWiz folder, malformed payload, or unreadable vault). */
      readonly failOpenReason?: string;
    }
  | {
      readonly kind: "deny";
      readonly code: PreToolGuardrailDenialCode;
      readonly trigger: PreToolGuardrailTrigger;
      readonly reason: string;
      readonly sessionKey: string;
      readonly workspaceId: string;
      readonly uncheckedPaths: readonly string[];
      readonly guardrails: readonly PreExecuteGuardrailPreview[];
    };

// ============================================================================
// Cross-Harness `Stop` & `SessionStart` Capture Contracts (`D015`, Sprint 12)
// ============================================================================

export type StopHookHarness = PreToolUseHarness;

export const STOP_HOOK_MATERIALITY_TRIGGERS = [
  "committed-changes",
  "architectural-or-infra-edit",
  "canonical-doc-overlap",
  "human-decision-cue",
] as const;

export type StopHookMaterialityTrigger = (typeof STOP_HOOK_MATERIALITY_TRIGGERS)[number];

export function isStopHookMaterialityTrigger(
  value: unknown,
): value is StopHookMaterialityTrigger {
  return (
    typeof value === "string" &&
    (STOP_HOOK_MATERIALITY_TRIGGERS as readonly string[]).includes(value)
  );
}

/**
 * Normalized cross-harness input to `evaluateStopCaptureNeed(...)` (`wikiwiz hook stop`, `D015`).
 * Bridges Antigravity (`continuationActive`, `terminationReason`, `transcriptPath`, `lastUserInput`),
 * Claude Code (`stop_hook_active`, `transcript_path`, `last_assistant_message`),
 * Cursor (`loop_count`, `status`, `workspace_roots`), and Codex (`Stop` / `SessionEnd`).
 */
export interface NormalizedStopHookInput {
  readonly harness: StopHookHarness;
  readonly sessionId: string;
  readonly workspacePath?: string;
  readonly cwd?: string;
  /** `true` when this turn is already a hook-driven continuation (`continuationActive` / `stop_hook_active` / `loop_count > 0`). */
  readonly continuationActive: boolean;
  /** Normalized host termination reason (e.g. `"NORMAL"`, `"USER_CANCELED"`, `"ERROR"`, `"completed"`). */
  readonly terminationReason?: string;
  /** Optional path to the harness session transcript file on disk. */
  readonly transcriptPath?: string;
  /** Optional most recent human prompt text supplied by the harness hook payload. */
  readonly lastUserInput?: string;
  /** Optional final assistant response text supplied by the harness hook payload. */
  readonly lastAssistantMessage?: string;
}

export type StopHookEvaluationDecision =
  | {
      readonly kind: "allow";
      readonly sessionKey: string;
      readonly workspaceId?: string;
      /** Explains why the stop passed immediately (e.g. `"continuation-active"`, `"auto-capture-disabled"`, `"routine-turn"`, `"already-captured"`). */
      readonly reason: string;
    }
  | {
      readonly kind: "continue";
      readonly sessionKey: string;
      readonly workspaceId: string;
      readonly triggers: readonly StopHookMaterialityTrigger[];
      /** Canonical node IDs potentially affected by this turn's edits or decisions. */
      readonly candidateDocIds: readonly string[];
      /** Workspace-relative files changed or committed without a corresponding WikiWiz sync. */
      readonly changedPaths: readonly string[];
      /** Bounded (`<= 350`-token) prose-safe continuation instruction returned to the harness. */
      readonly continuationReason: string;
    };

export type SessionStartHookDecision =
  | {
      readonly kind: "noop";
      readonly workspaceId?: string;
      readonly reason: string;
    }
  | {
      readonly kind: "inject";
      readonly workspaceId: string;
      readonly workspacePath: string;
      readonly tripwireMarkdown: string;
      readonly tokensUsed: number;
      readonly mapDigest: string;
    };

/**
 * Multi-harness support tiers & per-capability modes (`D016`, `WOS-110` / `WOS-113` / `WOS-120`,
 * amended Dec 18, 2026 to separate Full Experience vs. Headless vs. Deprecated legacy targets).
 */
export const HARNESS_SUPPORT_TIERS = ["full-experience", "headless", "deprecated"] as const;
export type HarnessSupportTier = (typeof HARNESS_SUPPORT_TIERS)[number];

export const HARNESS_CAPABILITY_MODES = [
  "native-hook",
  "mcp-fallback",
  "skill-fallback",
  "native-ui",
  "vsix-ui",
  "mcp-app-ui",
  "unsupported",
] as const;
export type HarnessCapabilityMode = (typeof HARNESS_CAPABILITY_MODES)[number];

export const FULL_EXPERIENCE_HARNESSES = [
  "antigravity",
  "codex",
  "vscode",
  "dsh",
] as const;

export const HEADLESS_HARNESSES = [
  "claude-code",
  "claude-desktop",
  "cursor",
  "grok-build",
  "kiro",
] as const;

export const DEPRECATED_HARNESSES = [
  "windsurf",
  "cline",
] as const;

/**
 * Capability matrix row reported by `wikiwiz doctor` and verified by Pillar 7 conformance (`D015`, `D016`).
 */
export interface HarnessCaptureCapabilityProfile {
  readonly harness: PreToolUseHarness | "vscode" | "claude-desktop";
  readonly supportTier?: HarnessSupportTier;
  readonly hasSessionStartHook: boolean;
  readonly hasPreToolUseHook: boolean;
  readonly hasPostToolUseHook: boolean;
  readonly hasStopHook: boolean;
  readonly hasSessionEndHook: boolean;
  readonly hasNativeTranscriptAdapter: boolean;
  readonly hasNativeHostLlm: boolean;
  readonly turn1ContextMode?: HarnessCapabilityMode;
  readonly preEditGuardrailMode?: HarnessCapabilityMode;
  readonly autoCaptureMode?: HarnessCapabilityMode;
  readonly uiSurfaceMode?: HarnessCapabilityMode;
}
