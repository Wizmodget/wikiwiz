/**
 * `onboarding.preview` / `onboarding.run` Host handlers (`D011`, `WOS-74`,
 * `src/host/service/onboarding.ts`).
 *
 * Guided Existing-Project Onboarding turns an ordinary repository into a WikiWiz workspace in two
 * calm, fully transparent steps:
 *
 * 1. {@link onboardingPreview} performs one bounded, secret-free scan
 *    (`src/host/onboarding.ts`) and attaches the live `ai.settings` snapshot, so the client can show
 *    the discovered sources, the recent commit themes, and the exact model/token disclosure before
 *    any synthesis runs (`D010`). It makes `0` `ctx.llm` calls and creates `0`
 *    `.wikiwiz/*.sqlite` sidecars.
 * 2. {@link onboardingRun} initializes `.wikiwiz/config.yaml` plus an empty `wiki/` directory and,
 *    for `"starter-pack"` mode, stages `wiki/home.md` and `3..6` curated starter documents as
 *    `create-node` proposals in `.wikiwiz/staging.sqlite` through the locked
 *    `submitProposal` validation path. Nothing is written to `wiki/` until a human certifies the
 *    drafts in `Inbox` (`D003`) — `"empty-vault"` mode makes `0` `ctx.llm` calls and stages nothing.
 *
 * Existing vaults are never clobbered: a run against a vault that already holds canonical nodes is
 * rejected with `VALIDATION_ERROR`; only a `0`-node vault may be re-run.
 */

import fs from "node:fs";
import path from "node:path";

import {
  isBackupScope,
  isInRepoHistoryMode,
  isStorageMode,
  parseWorkspaceManifest,
  serializeWorkspaceManifest,
  WORKSPACE_PLANNING_MODES,
  WORKSPACE_PLANNING_PRESETS,
} from "@wikiwiz/core";
import type {
  BackupScope,
  InRepoHistoryMode,
  ProposalSubmission,
  ScopeSelector,
  StagedProposalRecord,
  StorageMode,
  WorkspaceBackupConfig,
  WorkspaceManifest,
  WorkspaceManifestStorage,
  WorkspacePlanningConfig,
  WorkspacePlanningMode,
  WorkspacePlanningPreset,
} from "@wikiwiz/core";

import {
  buildDeterministicOnboardingStarterPack,
  stripCaptureProvenanceFooter,
} from "../prompts.js";
import type {
  BuildProjectOnboardingPromptInput,
  OnboardingStarterNodeDraft,
  ParsedProjectOnboardingStarterPack,
} from "../prompts.js";
import { isOnboardingRunMode, ONBOARDING_RUN_MODES } from "../contracts.js";
import type {
  OnboardingInitializeParams,
  OnboardingInitializeResult,
  OnboardingPreviewParams,
  OnboardingPreviewResult,
  OnboardingRunMode,
  OnboardingRunParams,
  OnboardingRunResult,
  OnboardingSourceItem,
  OnboardingStarterDraftSummary,
  PendingProposalSummary,
  WikiWizAiModelOption,
  WikiWizAiModelSelection,
} from "../contracts.js";
import type { WikiWizAiSettingsStore } from "../ai-settings.js";
import { validationError } from "../errors.js";
import type { WikiWizLlmAdapter } from "../llm.js";
import { synthesizeProjectOnboardingStarterPack, withEffectiveRoute } from "../llm.js";
import {
  deriveOnboardingProjectName,
  hasOnboardingWorkspaceManifest,
  ONBOARDING_MANIFEST_RELATIVE_PATH,
  ONBOARDING_NODES_DIR,
  resolveOnboardingScanRoot,
  scanProjectForOnboarding,
} from "../onboarding.js";
import { buildProposalHumanBriefForRecord } from "../proposal-brief.js";
import { assertNotAborted, openWorkspaceRuntime } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { ensureManagedVaultGitRepo } from "../git-sync.js";
import {
  deriveManagedVaultPath,
  readStorageBindings,
  resolveCanonicalProjectRoot,
  resolveVaultLocation,
  updateManifestExtendedSections,
  upsertStorageBinding,
  writeStorageBindings,
} from "../vault.js";
import {
  findRegisteredWorkspace,
  readWorkspaceRegistry,
  resolveActiveSiloId,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "../workspace-registry.js";
import { submitProposal } from "./proposals.js";

/** Vault-relative path of the manifest created by a successful `onboarding.run`. */
export const ONBOARDING_CREATED_CONFIG_PATH = ONBOARDING_MANIFEST_RELATIVE_PATH;

/** Producer id stamped on every starter-pack proposal. */
export const ONBOARDING_PRODUCER_ID = "wikiwiz-onboarding" as const;

/** Deterministic owner/seam fallbacks used by the starter pack (`D010`). */
const ONBOARDING_DEFAULT_OWNERS: readonly string[] = ["team"];
const ONBOARDING_DEFAULT_SCOPES: readonly ScopeSelector[] = ["domain:context-management"];

/** Reported when `ctx.llm` is absent or advertises no provider route. */
export const ONBOARDING_OFFLINE_FALLBACK_REASON =
  "No Host `ctx.llm` provider route is active; built the deterministic starter pack from repository files." as const;

/** Reported when a route exists but produced no schema-valid starter pack. */
export const ONBOARDING_LLM_REJECTED_FALLBACK_REASON =
  "The Host model returned no schema-valid starter pack; built the deterministic starter pack from repository files." as const;

/** Service dependencies for `onboarding.preview` (`D010` model/token disclosure). */
export interface OnboardingPreviewDeps {
  readonly aiSettings: WikiWizAiSettingsStore;
  readonly registryPath?: string;
  readonly matchedBackupSlugResolver?: (workspacePath: string) => string | null;
}

/** Service dependencies for `onboarding.run` and `onboarding.initialize`. */
export interface OnboardingRunDeps {
  /** Runtime for the target workspace; opened by the caller so sidecars stay canonical (`D008`). */
  readonly runtime: WorkspaceRuntime;
  /** Optional runtime opener used when `storageMode === "managed-separate"` creates an external vault. */
  readonly openRuntime?: (workspacePath: string) => WorkspaceRuntime;
  /** `D010` routed adapter (`withEffectiveRoute`), or `undefined` when the Host is offline. */
  readonly llm?: WikiWizLlmAdapter | undefined;
  /**
   * When `true` (or when `registryPath` is supplied), upserts the onboarded vault into
   * `$WIKIWIZ_HOME/registry.json` (`D012`) so multi-harness Workspace Switchers discover it.
   */
  readonly registerInWorkspaceRegistry?: boolean;
  /** Optional `$WIKIWIZ_HOME/registry.json` override (isolated tests / custom `$WIKIWIZ_HOME`). */
  readonly registryPath?: string;
  /** Optional Life-Silo hint for a freshly onboarded workspace (`D012`). */
  readonly siloHint?: string | null;
  /** Optional managed-vault root resolver for `"managed-separate"` onboarding (`D018`). */
  readonly managedVaultRootResolver?: (workspacePath: string, workspaceId: string) => string;
}

/** Best-effort registration of an onboarded vault into `$WIKIWIZ_HOME/registry.json` (`D012`). */
function registerOnboardedWorkspace(
  workspacePath: string,
  workspaceId: string,
  projectName: string,
  deps: OnboardingRunDeps,
  storageInfo?: { readonly storageMode?: StorageMode; readonly managedVaultPath?: string },
): void {
  if (deps.registerInWorkspaceRegistry !== true && deps.registryPath === undefined) {
    return;
  }
  try {
    const read = readWorkspaceRegistry(deps.registryPath);
    const existing = findRegisteredWorkspace(read.registry, workspacePath);
    const siloId = resolveActiveSiloId({
      ...(existing !== null ? { registrySiloId: existing.siloId } : {}),
      dshSiloHint: deps.siloHint ?? null,
    });
    const updated = upsertRegistryWorkspace(read.registry, {
      workspaceId,
      workspacePath,
      siloId,
      ...(existing?.collectionId !== undefined ? { collectionId: existing.collectionId } : {}),
      name: projectName,
      ...(storageInfo?.storageMode !== undefined ? { storageMode: storageInfo.storageMode } : {}),
      ...(storageInfo?.managedVaultPath !== undefined
        ? { managedVaultPath: storageInfo.managedVaultPath }
        : {}),
    });
    writeWorkspaceRegistry(updated, read.registryPath);
  } catch {
    // Registry persistence is best-effort: onboarding (`D011`) must not fail if `$WIKIWIZ_HOME`
    // is read-only or unavailable.
  }
}

/** Accepts an optional non-empty string parameter, rejecting any other shape loudly. */
function requireOptionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(`onboarding \`${field}\` must be a non-empty string when provided.`, {
      [field]: value,
    });
  }
  return value.trim();
}

/** Resolves an explicitly requested run mode (`undefined` when omitted so auto-detection applies). */
function resolveExplicitRunMode(value: unknown): OnboardingRunMode | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isOnboardingRunMode(value)) {
    throw validationError(
      `onboarding.run \`mode\` must be one of ${ONBOARDING_RUN_MODES.join(", ")}.`,
      { mode: value },
    );
  }
  return value;
}

const PLANNING_MODE_SET: ReadonlySet<string> = new Set(WORKSPACE_PLANNING_MODES);
const PLANNING_PRESET_SET: ReadonlySet<string> = new Set(WORKSPACE_PLANNING_PRESETS);

function normalizeOptionalStringArray(
  value: unknown,
  field: string,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw validationError(`onboarding.run \`planning.${field}\` must be an array of strings.`, {
      [field]: value,
    });
  }
  const normalized: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      throw validationError(
        `onboarding.run \`planning.${field}\` entries must be non-empty strings.`,
        { [field]: value },
      );
    }
    normalized.push(entry.trim());
  }
  return normalized;
}

/** Validates and normalizes an optional `WorkspacePlanningConfig` passed into `onboarding.run` (`D016`). */
export function normalizeOnboardingPlanningConfig(
  value: unknown,
): WorkspacePlanningConfig | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw validationError("onboarding.run `planning` must be a planning configuration object.", {
      planning: value,
    });
  }
  const record = value as Record<string, unknown>;
  const rawMode = record["mode"];
  if (typeof rawMode !== "string" || !PLANNING_MODE_SET.has(rawMode)) {
    throw validationError(
      `onboarding.run \`planning.mode\` must be one of ${WORKSPACE_PLANNING_MODES.join(", ")}.`,
      { mode: rawMode },
    );
  }
  const rawPreset = record["preset"];
  let preset: WorkspacePlanningPreset | undefined;
  if (rawPreset !== undefined) {
    if (typeof rawPreset !== "string" || !PLANNING_PRESET_SET.has(rawPreset)) {
      throw validationError(
        `onboarding.run \`planning.preset\` must be one of ${WORKSPACE_PLANNING_PRESETS.join(", ")}.`,
        { preset: rawPreset },
      );
    }
    preset = rawPreset as WorkspacePlanningPreset;
  }
  const trackerLabel = requireOptionalText(record["trackerLabel"], "planning.trackerLabel");
  const teamKey = requireOptionalText(record["teamKey"], "planning.teamKey");
  const adapter = requireOptionalText(record["adapter"], "planning.adapter");
  const uriSchemes = normalizeOptionalStringArray(record["uriSchemes"], "uriSchemes");
  const issueKeyPrefixes = normalizeOptionalStringArray(
    record["issueKeyPrefixes"],
    "issueKeyPrefixes",
  );
  const mcpCreateTools = normalizeOptionalStringArray(record["mcpCreateTools"], "mcpCreateTools");

  return {
    mode: rawMode as WorkspacePlanningMode,
    ...(preset !== undefined ? { preset } : {}),
    ...(trackerLabel !== undefined ? { trackerLabel } : {}),
    ...(uriSchemes !== undefined ? { uriSchemes } : {}),
    ...(issueKeyPrefixes !== undefined ? { issueKeyPrefixes } : {}),
    ...(teamKey !== undefined ? { teamKey } : {}),
    ...(mcpCreateTools !== undefined ? { mcpCreateTools } : {}),
    ...(adapter !== undefined ? { adapter } : {}),
  };
}

/** Slugs a human project label into a canonical `workspace.id`. */
export function slugifyOnboardingWorkspaceId(raw: string): string {
  const slug = (typeof raw === "string" ? raw : "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/u, "");
  return slug.length > 0 ? slug : "workspace";
}

/** Keeps a generated YAML plain scalar free of structural or comment-injecting characters. */
function sanitizeManifestLabel(raw: string): string {
  const cleaned = (typeof raw === "string" ? raw : "")
    .replace(/[\r\n\t]+/gu, " ")
    .replace(/[#:'"`{}[\]&*!|>%@,\\]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 120)
    .trim();
  return cleaned.length > 0 ? cleaned : "Project";
}

/**
 * Builds the canonical `WorkspaceManifest` written by guided onboarding (`D011`, `D016`, `D018`),
 * including optional `storage` and `planning` configuration passed during setup.
 */
export function buildOnboardingWorkspaceManifest(input: {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly planning?: WorkspacePlanningConfig;
  readonly storageMode?: StorageMode;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly managedVaultPath?: string;
  readonly backup?: WorkspaceBackupConfig;
}): WorkspaceManifest {
  const workspaceId = sanitizeManifestLabel(input.workspaceId).replace(/\s+/gu, "-");
  const workspaceName = sanitizeManifestLabel(input.workspaceName);
  const storage: WorkspaceManifestStorage = {
    canonicalRef: "refs/heads/main",
    derivedIndex: ".wikiwiz/index.sqlite",
    stagingStore: ".wikiwiz/staging.sqlite",
    telemetryStore: ".wikiwiz/telemetry.sqlite",
    ...(input.storageMode !== undefined ? { mode: input.storageMode } : {}),
    ...(input.inRepoHistoryMode !== undefined
      ? { inRepoHistoryMode: input.inRepoHistoryMode }
      : {}),
    ...(input.managedVaultPath !== undefined ? { managedVaultPath: input.managedVaultPath } : {}),
    ...(input.backup !== undefined ? { backup: input.backup } : {}),
  };
  return {
    schemaVersion: "0.1.0",
    workspace: {
      id: workspaceId.length > 0 ? workspaceId : "workspace",
      name: workspaceName,
      role: "product-workspace",
      nodesDir: ONBOARDING_NODES_DIR,
    },
    storage,
    ontology: {
      packs: ["wizos-core-v1"],
    },
    ...(input.planning !== undefined ? { planning: input.planning } : {}),
    modelTiers: {
      frontier: {
        posture: "Ambiguity resolution, architecture, contradiction synthesis, strategic red-teaming",
      },
      economy: {
        posture:
          "Spec-locked execution, bulk session harvesting, digest generation, deterministic hygiene",
      },
    },
  };
}

/**
 * Renders the minimal, fully schema-valid `.wikiwiz/config.yaml` written by guided onboarding.
 */
export function renderOnboardingWorkspaceConfig(input: {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly planning?: WorkspacePlanningConfig;
  readonly storageMode?: StorageMode;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly managedVaultPath?: string;
  readonly backup?: WorkspaceBackupConfig;
}): string {
  return `# WikiWiz Workspace Manifest (created by guided project onboarding).\n${serializeWorkspaceManifest(
    buildOnboardingWorkspaceManifest(input),
  )}`;
}

/** Maps one curated starter draft onto the locked `create-node` proposal shape. */
function toOnboardingProposalSubmission(draft: OnboardingStarterNodeDraft): ProposalSubmission {
  return {
    operation: "create-node",
    targetNodeId: draft.nodeId,
    candidateNodeType: draft.type,
    candidateEpistemicStatus: draft.status,
    targetRelativePath: draft.relativePath,
    proposedMarkdown: draft.proposedMarkdown,
    rationale: draft.rationale,
    producerId: ONBOARDING_PRODUCER_ID,
    modelTier: "economy",
    ...(draft.scopes.length > 0 ? { scopes: draft.scopes } : {}),
    // Deterministic staging receipts: the drafts are distilled from the scanned repository, and an
    // empty ref list keeps the Inbox brief byte-identical to the one computed at draft time.
    provenanceRefs: [],
  };
}

/**
 * Builds the same `PendingProposalSummary` the Inbox renders for a net-new draft.
 *
 * `targetTitle` comes from the curated draft (the exact title the human just saw in the preview)
 * and `targetNodeExists` is `false` by construction, so no canonical node is read or implied.
 */
function buildOnboardingPendingSummary(
  record: StagedProposalRecord,
  draft: OnboardingStarterNodeDraft,
): PendingProposalSummary {
  return {
    proposalId: record.proposalId,
    operation: record.operation,
    targetNodeId: record.targetNodeId,
    targetTitle: draft.title,
    targetNodeExists: false,
    supersedesNodeId: record.supersedesNodeId,
    candidateNodeType: record.candidateNodeType,
    candidateEpistemicStatus: record.candidateEpistemicStatus,
    targetRelativePath: record.targetRelativePath,
    rationale: stripCaptureProvenanceFooter(record.rationale),
    producerId: record.producerId,
    modelTier: record.modelTier,
    confidence: record.confidence,
    scopes: record.scopes,
    provenanceRefs: record.provenanceRefs,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    baseContentSha256: null,
    humanBrief: buildProposalHumanBriefForRecord(record, null),
  };
}

function scoreStarterModelCapability(option: WikiWizAiModelOption): number {
  const label = `${option.provider}/${option.model} ${option.modelName}`.toLowerCase();
  let score = 0;
  if (/(?:opus|gpt-5|o3|o1|pro|reasoner|frontier|ultra)/u.test(label)) {
    score += 40;
  } else if (/(?:sonnet|gpt-4\.1|gpt-4o|deepseek-chat|deepseek-v3|large)/u.test(label)) {
    score += 20;
  }
  if (/(?:mini|nano|haiku|flash-lite|lite|micro|small|instant|8b|7b|3b)/u.test(label)) {
    score -= 25;
  } else if (/(?:flash)/u.test(label)) {
    score -= 10;
  }
  return score;
}

/** Selects the highest-capability available starter model (`D022` §4). */
export function selectBestStarterModelOption(
  availableModels: readonly WikiWizAiModelOption[],
  effectiveModel?: WikiWizAiModelSelection | null,
): WikiWizAiModelOption | null {
  if (availableModels.length === 0) {
    return null;
  }
  let best = availableModels[0]!;
  let bestScore = scoreStarterModelCapability(best);
  for (let i = 1; i < availableModels.length; i += 1) {
    const candidate = availableModels[i]!;
    const candidateScore = scoreStarterModelCapability(candidate);
    if (candidateScore > bestScore) {
      best = candidate;
      bestScore = candidateScore;
    } else if (
      candidateScore === bestScore &&
      effectiveModel !== undefined &&
      effectiveModel !== null &&
      candidate.provider === effectiveModel.provider &&
      candidate.model === effectiveModel.model
    ) {
      best = candidate;
    }
  }
  return best;
}

function resolveStarterModelSelection(
  starterModelId: string | null | undefined,
  availableModels: readonly WikiWizAiModelOption[],
  effectiveModel?: WikiWizAiModelSelection | null,
): WikiWizAiModelSelection | undefined {
  if (typeof starterModelId === "string" && starterModelId.trim().length > 0) {
    const target = starterModelId.trim();
    const matched = availableModels.find(
      (option) =>
        option.model === target ||
        `${option.provider}/${option.model}` === target ||
        `${option.provider}:${option.model}` === target ||
        `${option.provider}\u0000${option.model}` === target,
    );
    if (matched !== undefined) {
      return { provider: matched.provider, model: matched.model };
    }
    const slashIdx = target.indexOf("/");
    if (slashIdx > 0 && slashIdx < target.length - 1) {
      return {
        provider: target.slice(0, slashIdx),
        model: target.slice(slashIdx + 1),
      };
    }
    if (effectiveModel !== undefined && effectiveModel !== null) {
      return { provider: effectiveModel.provider, model: target };
    }
    return undefined;
  }

  const best = selectBestStarterModelOption(availableModels, effectiveModel);
  if (best !== null) {
    return { provider: best.provider, model: best.model };
  }
  return effectiveModel ?? undefined;
}

function normalizeOptionalBackupConfig(value: unknown): WorkspaceBackupConfig | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw validationError("onboarding `backup` must be a configuration object.", { backup: value });
  }
  const record = value as Record<string, unknown>;
  if (typeof record["enabled"] !== "boolean") {
    throw validationError("onboarding `backup.enabled` must be a boolean.", {
      enabled: record["enabled"],
    });
  }
  if (!isBackupScope(record["scope"])) {
    throw validationError('onboarding `backup.scope` must be "unified" or "dedicated".', {
      scope: record["scope"],
    });
  }
  const remoteUrl = requireOptionalText(record["remoteUrl"], "backup.remoteUrl");
  const branch = requireOptionalText(record["branch"], "backup.branch");
  const vaultSlug = requireOptionalText(record["vaultSlug"], "backup.vaultSlug");
  return {
    enabled: record["enabled"],
    scope: record["scope"] as BackupScope,
    ...(remoteUrl !== undefined ? { remoteUrl } : {}),
    ...(branch !== undefined ? { branch } : {}),
    ...(vaultSlug !== undefined ? { vaultSlug } : {}),
  };
}

function defaultManagedVaultPath(
  workspacePath: string,
  workspaceId: string,
  deps: OnboardingRunDeps,
): string {
  if (deps.managedVaultRootResolver !== undefined) {
    return path.resolve(deps.managedVaultRootResolver(workspacePath, workspaceId));
  }
  const canonical = resolveCanonicalProjectRoot(workspacePath);
  const homeOptions = deps.registryPath !== undefined ? { registryPath: deps.registryPath } : {};
  return deriveManagedVaultPath(
    canonical.projectRoot,
    workspaceId,
    canonical.canonicalProjectKey,
    homeOptions,
  );
}

/**
 * `onboarding.preview`: bounded, `0`-LLM repository scan plus transparent model disclosure.
 *
 * Never throws `VAULT_NOT_FOUND` for a plain folder: the only failures are a missing directory
 * (`NOT_FOUND`) or malformed parameters (`VALIDATION_ERROR`).
 */
export async function onboardingPreview(
  workspacePath: string,
  params: OnboardingPreviewParams,
  signal: AbortSignal | undefined,
  deps: OnboardingPreviewDeps,
): Promise<OnboardingPreviewResult> {
  assertNotAborted(signal);
  requireOptionalText(params?.workspacePath, "workspacePath");

  let alreadyInitialized = hasOnboardingWorkspaceManifest(workspacePath);
  if (!alreadyInitialized) {
    const homeOptions = deps.registryPath !== undefined ? { registryPath: deps.registryPath } : {};
    const location = resolveVaultLocation(workspacePath, homeOptions);
    if (
      location.mode === "managed-separate" &&
      hasOnboardingWorkspaceManifest(location.vaultRoot)
    ) {
      alreadyInitialized = true;
    }
  }
  if (!alreadyInitialized && deps.registryPath !== undefined) {
    const read = readWorkspaceRegistry(deps.registryPath);
    const registered = findRegisteredWorkspace(read.registry, workspacePath);
    if (
      registered?.storageMode === "managed-separate" &&
      registered.managedVaultPath !== undefined &&
      hasOnboardingWorkspaceManifest(registered.managedVaultPath)
    ) {
      alreadyInitialized = true;
    }
  }

  const scan = scanProjectForOnboarding({ workspacePath, signal });
  assertNotAborted(signal);

  const sources: OnboardingSourceItem[] = scan.sources.map((source) => ({
    relativePath: source.relativePath,
    kind: source.kind,
    byteLength: source.byteLength,
    summary: source.summary,
  }));

  // `D010`: the client discloses the effective model and available routes before synthesis.
  // A non-vault directory cannot reach a telemetry sidecar (`openWorkspaceTelemetry` returns
  // `null` without a manifest), so this read creates no `.wikiwiz/*.sqlite` file.
  const aiSettings = await deps.aiSettings.read(workspacePath);
  assertNotAborted(signal);

  const bestStarterOption = selectBestStarterModelOption(
    aiSettings.availableModels,
    aiSettings.effectiveModel,
  );
  const recommendedStarterModelId =
    bestStarterOption?.model ?? aiSettings.effectiveModel?.model ?? null;
  const matchedBackupVaultSlug = deps.matchedBackupSlugResolver?.(workspacePath) ?? null;

  return {
    workspacePath,
    projectName: scan.projectName,
    alreadyInitialized,
    sources,
    recentCommitSubjects: scan.recentCommitSubjects,
    totalScannedBytes: scan.totalScannedBytes,
    aiSettings,
    hasExistingProjectSignals: scan.hasExistingProjectSignals,
    recommendedMode: scan.recommendedMode,
    humanizedFolderName: deriveOnboardingProjectName(workspacePath),
    isGitRepo: scan.gitAvailable,
    defaultStorageMode: "managed-separate",
    availableStarterModels: aiSettings.availableModels,
    recommendedStarterModelId,
    matchedBackupVaultSlug,
    scannedDirectories: scan.scannedDirectories,
  };
}

async function executeOnboarding(
  workspacePath: string,
  params: OnboardingRunParams,
  signal: AbortSignal | undefined,
  deps: OnboardingRunDeps,
  options: { readonly requireExplicitStorageMode: boolean },
): Promise<OnboardingRunResult> {
  assertNotAborted(signal);
  const requestedMode = resolveExplicitRunMode(params?.mode);
  const projectNameOverride = requireOptionalText(params?.projectName, "projectName");
  const planning = normalizeOnboardingPlanningConfig(params?.planning);

  let storageMode: StorageMode | undefined;
  if (params?.storageMode !== undefined && params?.storageMode !== null) {
    if (!isStorageMode(params.storageMode)) {
      throw validationError(
        'onboarding `storageMode` must be "managed-separate" or "in-repo".',
        { storageMode: params.storageMode },
      );
    }
    storageMode = params.storageMode;
  } else if (options.requireExplicitStorageMode) {
    throw validationError(
      'onboarding.initialize requires an explicit `storageMode` ("managed-separate" or "in-repo").',
      { storageMode: params?.storageMode },
    );
  }

  let inRepoHistoryMode: InRepoHistoryMode | undefined;
  if (params?.inRepoHistoryMode !== undefined && params?.inRepoHistoryMode !== null) {
    if (!isInRepoHistoryMode(params.inRepoHistoryMode)) {
      throw validationError(
        'onboarding `inRepoHistoryMode` must be "with-project" or "auto-background".',
        { inRepoHistoryMode: params.inRepoHistoryMode },
      );
    }
    inRepoHistoryMode = params.inRepoHistoryMode;
  }

  const backup = normalizeOptionalBackupConfig(params?.backup);
  const starterModelId =
    params?.starterModelId === null
      ? null
      : requireOptionalText(params?.starterModelId, "starterModelId");

  const alreadyInitializedInRepo = hasOnboardingWorkspaceManifest(workspacePath);
  if (alreadyInitializedInRepo) {
    // Never clobber a real vault. Only a `0`-node vault may be re-run (idempotent re-onboarding).
    const prepared = deps.runtime.prepare(signal);
    assertNotAborted(signal);
    const nodeCount = prepared.snapshot.nodes.filter((node) => !node.provenance.inherited).length;
    if (nodeCount > 0) {
      throw validationError(
        `onboarding.run refuses to initialize "${workspacePath}": this WikiWiz vault already contains ${nodeCount} canonical node${nodeCount === 1 ? "" : "s"}. Open an existing repository folder instead of re-running onboarding over canonical truth.`,
        { workspacePath, nodeCount },
      );
    }
  } else {
    // A missing or non-directory target is a loud, calm error before anything is written.
    resolveOnboardingScanRoot(workspacePath);
  }

  const scan = scanProjectForOnboarding({
    workspacePath,
    ...(projectNameOverride !== undefined ? { projectName: projectNameOverride } : {}),
    signal,
  });
  assertNotAborted(signal);

  const mode: OnboardingRunMode = requestedMode ?? scan.recommendedMode;
  const projectName = projectNameOverride ?? scan.projectName;
  const workspaceId = slugifyOnboardingWorkspaceId(projectName);

  const effectiveStorageMode: StorageMode = storageMode ?? "in-repo";
  if (
    effectiveStorageMode === "in-repo" &&
    inRepoHistoryMode === undefined &&
    storageMode === "in-repo" &&
    scan.gitAvailable
  ) {
    inRepoHistoryMode = "with-project";
  }

  const canonical = resolveCanonicalProjectRoot(workspacePath);
  const storageHomeOptions =
    deps.registryPath !== undefined ? { registryPath: deps.registryPath } : {};
  const vaultPath =
    alreadyInitializedInRepo || effectiveStorageMode === "in-repo"
      ? workspacePath
      : defaultManagedVaultPath(workspacePath, workspaceId, deps);
  const configAbsolutePath = path.join(vaultPath, ONBOARDING_MANIFEST_RELATIVE_PATH);
  const vaultAlreadyInitialized = hasOnboardingWorkspaceManifest(vaultPath);

  if (!vaultAlreadyInitialized) {
    fs.mkdirSync(path.dirname(configAbsolutePath), { recursive: true });
    fs.writeFileSync(
      configAbsolutePath,
      renderOnboardingWorkspaceConfig({
        workspaceId,
        workspaceName: projectName,
        ...(planning !== undefined ? { planning } : {}),
        ...(storageMode !== undefined ? { storageMode: effectiveStorageMode } : {}),
        ...(inRepoHistoryMode !== undefined ? { inRepoHistoryMode } : {}),
        ...(effectiveStorageMode === "managed-separate" ? { managedVaultPath: vaultPath } : {}),
        ...(backup !== undefined ? { backup } : {}),
      }),
      "utf8",
    );
    if (effectiveStorageMode === "in-repo") {
      updateManifestExtendedSections(vaultPath, {
        storage: {
          initializedAsGitRepo: canonical.isGitRepo,
        },
      });
    }
  } else if (planning !== undefined) {
    const rawExisting = fs.readFileSync(configAbsolutePath, "utf8");
    const parsedExisting = parseWorkspaceManifest(rawExisting, {
      relativePath: ONBOARDING_MANIFEST_RELATIVE_PATH,
    });
    if (parsedExisting.manifest !== null) {
      fs.writeFileSync(
        configAbsolutePath,
        serializeWorkspaceManifest({ ...parsedExisting.manifest, planning }),
        "utf8",
      );
    }
  }
  // `D003`: the vault starts empty. Starter content only ever lands through Inbox certification.
  fs.mkdirSync(path.join(vaultPath, ONBOARDING_NODES_DIR), { recursive: true });
  if (effectiveStorageMode === "managed-separate") {
    ensureManagedVaultGitRepo(vaultPath);
  }
  const { document: bindingsDoc } = readStorageBindings(storageHomeOptions);
  writeStorageBindings(
    upsertStorageBinding(bindingsDoc, {
      canonicalProjectKey: canonical.canonicalProjectKey,
      projectRoot: canonical.projectRoot,
      workspaceId,
      workspaceName: projectName,
      isGitRepo: canonical.isGitRepo,
      mode: effectiveStorageMode,
      ...(effectiveStorageMode === "managed-separate" ? { managedVaultPath: vaultPath } : {}),
      ...(inRepoHistoryMode !== undefined ? { inRepoHistoryMode } : {}),
      initializedAsGitRepo: canonical.isGitRepo,
      ...(backup !== undefined ? { backup } : {}),
      updatedAt: new Date().toISOString(),
    }),
    storageHomeOptions,
  );
  registerOnboardedWorkspace(workspacePath, workspaceId, projectName, deps, {
    storageMode: effectiveStorageMode,
    ...(effectiveStorageMode === "managed-separate" ? { managedVaultPath: vaultPath } : {}),
  });

  const baseResult: Omit<OnboardingRunResult, "stagedProposals" | "starterDrafts" | "usedLlm"> = {
    initialized: true as const,
    mode,
    workspaceId,
    storageMode: effectiveStorageMode,
    vaultPath,
    createdConfigPath: ONBOARDING_CREATED_CONFIG_PATH,
  };

  if (mode === "empty-vault") {
    return {
      ...baseResult,
      stagedProposals: [],
      starterDrafts: [],
      usedLlm: false,
    };
  }

  const promptInput: BuildProjectOnboardingPromptInput = {
    workspaceId,
    projectName,
    owners: ONBOARDING_DEFAULT_OWNERS,
    defaultScopes: ONBOARDING_DEFAULT_SCOPES,
    sources: scan.sources.map((source) => ({
      relativePath: source.relativePath,
      kind: source.kind,
      summary: source.summary,
      excerpt: source.excerpt,
    })),
    recentCommitSubjects: scan.recentCommitSubjects,
  };

  let pack: ParsedProjectOnboardingStarterPack | null = null;
  let usedLlm = false;
  let fallbackReason: string | undefined;

  const llm = deps.llm;
  if (llm !== undefined && llm.isAvailable()) {
    let routedLlm = llm;
    try {
      const availableModels =
        typeof llm.listModels === "function" ? await llm.listModels() : [];
      const defaultRoute = await llm.resolveRoute();
      const preferredSelection = resolveStarterModelSelection(
        starterModelId,
        availableModels,
        defaultRoute,
      );
      if (preferredSelection !== undefined) {
        routedLlm = withEffectiveRoute(llm, async () => preferredSelection);
      }
      pack = await synthesizeProjectOnboardingStarterPack(routedLlm, promptInput, {
        projectName,
        defaultOwners: ONBOARDING_DEFAULT_OWNERS,
        defaultScopes: ONBOARDING_DEFAULT_SCOPES,
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch {
      pack = null;
    }
    assertNotAborted(signal);
    if (pack !== null) {
      usedLlm = true;
    } else {
      fallbackReason = ONBOARDING_LLM_REJECTED_FALLBACK_REASON;
    }
  } else {
    fallbackReason = ONBOARDING_OFFLINE_FALLBACK_REASON;
  }

  if (pack === null) {
    pack = buildDeterministicOnboardingStarterPack(promptInput);
  }

  const targetRuntime =
    path.resolve(vaultPath) === path.resolve(deps.runtime.workspacePath)
      ? deps.runtime
      : (deps.openRuntime?.(vaultPath) ??
        openWorkspaceRuntime({ workspacePath: vaultPath, mode: "worktree" }));
  const ownsTargetRuntime = targetRuntime !== deps.runtime;

  const stagedProposals: PendingProposalSummary[] = [];
  const starterDrafts: OnboardingStarterDraftSummary[] = [];
  try {
    for (const draft of pack.allDrafts) {
      assertNotAborted(signal);
      const { proposal } = submitProposal(
        targetRuntime,
        { workspacePath: vaultPath, submission: toOnboardingProposalSubmission(draft) },
        signal,
      );
      stagedProposals.push(buildOnboardingPendingSummary(proposal, draft));
      starterDrafts.push({
        nodeId: draft.nodeId,
        title: draft.title,
        navTitle: draft.navTitle,
        topic: draft.topic,
        type: draft.type,
        relativePath: draft.relativePath,
        proposalId: proposal.proposalId,
      });
    }
  } finally {
    if (ownsTargetRuntime) {
      try {
        targetRuntime.close();
      } catch {
        // Never mask onboarding outcome on close.
      }
    }
  }

  return {
    ...baseResult,
    stagedProposals,
    starterDrafts,
    usedLlm,
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  };
}

/**
 * `onboarding.initialize`: storage-first `D018` + `D022` onboarding requiring explicit
 * `storageMode` (`"managed-separate"` or `"in-repo"`) on both empty and existing folders.
 */
export async function onboardingInitialize(
  workspacePath: string,
  params: OnboardingInitializeParams,
  signal: AbortSignal | undefined,
  deps: OnboardingRunDeps,
): Promise<OnboardingInitializeResult> {
  return executeOnboarding(workspacePath, params, signal, deps, {
    requireExplicitStorageMode: true,
  });
}

/**
 * `onboarding.run`: backwards-compatible guided onboarding (`D011`, `D022`).
 * Preserves legacy callers that omit `storageMode`, while honoring `storageMode`,
 * `inRepoHistoryMode`, `starterModelId`, and `backup` when provided.
 */
export async function onboardingRun(
  workspacePath: string,
  params: OnboardingRunParams,
  signal: AbortSignal | undefined,
  deps: OnboardingRunDeps,
): Promise<OnboardingRunResult> {
  return executeOnboarding(workspacePath, params, signal, deps, {
    requireExplicitStorageMode: false,
  });
}

/** Resolves a project display name without scanning (used by diagnostics and tests). */
export function resolveOnboardingProjectName(workspacePath: string): string {
  return deriveOnboardingProjectName(workspacePath, null);
}
