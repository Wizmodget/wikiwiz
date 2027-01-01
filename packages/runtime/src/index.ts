/**
 * Public barrel for `@wikiwiz/runtime` (`D013`).
 *
 * The host-neutral backend: `WorkspaceRuntime`, the 20-method RPC service, the 7 canonical
 * pull-first tools, the cross-harness `PreToolUse` guardrail engine, the pluggable LLM adapter, and
 * the Silo/Collection registry. Harness packages (`wikiwiz-dsh-plugin`, `@wikiwiz/mcp`,
 * `@wikiwiz/vscode`, `@wikiwiz/cli`) import from here and contribute only their own transport.
 *
 * Browser bundles must import `@wikiwiz/runtime/contracts` or `@wikiwiz/runtime/proposal-brief`
 * instead: this root barrel reaches `node:fs` / `node:path` / `node:sqlite` through `@wikiwiz/core`
 * and the workspace runtime.
 */

// ---------------------------------------------------------------------------
// Locked contracts (also available as `@wikiwiz/runtime/contracts`)
// ---------------------------------------------------------------------------
export * from "./contracts.js";

// ---------------------------------------------------------------------------
// Errors & workspace runtime
// ---------------------------------------------------------------------------
export * from "./errors.js";
export * from "./vault.js";
export * from "./runtime.js";

// ---------------------------------------------------------------------------
// Durable sidecars, writes & governance text
// ---------------------------------------------------------------------------
export * from "./telemetry.js";
export * from "./write.js";
export * from "./prompts.js";
export {
  buildProposalHumanBriefForRecord,
  sanitizeStagedProposalProse,
} from "./proposal-brief.js";
export * from "./tripwire-catalog.js";
export * from "./capture.js";
export * from "./workspace-registry.js";

// ---------------------------------------------------------------------------
// Settings, approvals, credentials, onboarding & model synthesis
// ---------------------------------------------------------------------------
export * from "./ai-settings.js";
export * from "./approvals.js";
export * from "./credential-vault.js";
export * from "./folder-picker.js";
export * from "./onboarding.js";
export * from "./llm.js";
export * from "./update-check.js";

// ---------------------------------------------------------------------------
// Cross-harness guardrail engine
// ---------------------------------------------------------------------------
export * from "./guardrail.js";

// ---------------------------------------------------------------------------
// Cross-harness `Stop` / `PostToolUse` / `SessionStart` capture & isolated-index Git sync (`D015`)
// ---------------------------------------------------------------------------
export * from "./distill/index.js";
export * from "./git-sync.js";

// ---------------------------------------------------------------------------
// Metabolism schedules
// ---------------------------------------------------------------------------
export * from "./metabolism/templates.js";
export * from "./metabolism/types.js";
export * from "./metabolism/validate.js";

// ---------------------------------------------------------------------------
// RPC service (52 locked methods)
// ---------------------------------------------------------------------------
export * from "./service/index.js";
export * from "./service/auto-sweep.js";
export { draftCombinedProposals, restoreSupersededProposals } from "./service/proposals.js";
export * from "./service/clipboard.js";
export * from "./service/approvals.js";
export * from "./service/recent-changes.js";
export {
  type StorageServiceOptions,
  getSharedBackgroundCommitQueue,
  threeWayMergeMarkdown,
  connectUnifiedBackupAndMatch,
  normalizeGitRemoteUrl,
  computeProjectFingerprint,
  readUnifiedAddressBook,
  writeUnifiedAddressBook,
  matchProjectInAddressBook,
  storageGetStatus,
  storageConfigure,
  storageMoveLocation,
  storageSyncNow,
  createStorageRpcHandlers,
} from "./service/storage.js";
export {
  type AiHandoffDispatcher,
  type AiSettingsServiceDependencies,
  type AiSettingsServiceHandle,
  aiSettingsGet,
  aiSettingsUpdate,
  aiSaveApiKey,
  aiDeleteApiKey,
  aiGetGlobalSettings,
  aiUpdateGlobalSettings,
  aiTestConnection,
  aiListHostModels,
  aiHandoffAction,
  listAvailableStarterModels,
  createAiSettingsServiceHandlers,
} from "./service/ai-settings.js";
export {
  type WorkspaceStatusOptions,
  type WorkspaceConfigureBoundaryHooks,
  type DiscoveredOpenFolderCandidate,
  type WorkspaceDiscoverOpenFoldersHooks,
  type WorkspacePickFolderHooks,
  workspaceStatus,
  workspaceConfigureBoundary,
  workspaceCommitWiki,
  workspaceSetConnectionEdge,
  workspaceDiscoverOpenFolders,
  workspacePickFolder,
} from "./service/workspace.js";
export * from "./service/workspace-register.js";
export {
  type OnboardingPreviewDeps,
  type OnboardingRunDeps,
  buildOnboardingWorkspaceManifest,
  normalizeOnboardingPlanningConfig,
  renderOnboardingWorkspaceConfig,
  selectBestStarterModelOption,
  onboardingPreview,
  onboardingRun,
  onboardingInitialize,
} from "./service/onboarding.js";
export {
  type ProseSimplifyOptions,
  PROSE_SIMPLIFY_OFFLINE_REASON,
  PROSE_SIMPLIFY_EMPTY_REASON,
  getSimplifyPlaneAvailability,
  proseSimplify,
} from "./service/simplify.js";
export {
  type SearchAskCitedOptions,
  searchAskCited,
} from "./service/ask-cited.js";

// ---------------------------------------------------------------------------
// 7 canonical pull-first tools
// ---------------------------------------------------------------------------
export * from "./tools/index.js";
export * from "./tools/define-tool.js";
export * from "./tools/format.js";
export * from "./tools/args.js";
export * from "./tools/context-compile.js";
export * from "./tools/node-read.js";
export * from "./tools/graph-impact.js";
export * from "./tools/proposals-submit.js";
export * from "./tools/search.js";
export * from "./tools/check.js";
export * from "./tools/capture.js";
