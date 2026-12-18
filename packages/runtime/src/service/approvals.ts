/**
 * `approvals.getSettings` & `approvals.updateSettings` Host RPC handlers (`D019` §2).
 *
 * Exposes the three presets (`strict`, `balanced`, `hands-off`), the five overridable category
 * actions (`housekeeping`, `factual-operational`, `verified-runtime-traps`, `user-directed-chat`,
 * `core-governance`), and the immutable `always_inbox_hard_floor` reasons.
 */

import path from "node:path";

import {
  ALWAYS_INBOX_HARD_FLOOR_REASONS,
  DEFAULT_APPROVAL_PRESET,
  resolveEffectiveApprovalMap,
} from "@wikiwiz/core";

import {
  isTranscriptVerificationSupported,
  readApprovalSettings,
  validateApprovalSettingsUpdate,
  writeApprovalSettings,
} from "../approvals.js";
import { createUninitializedWorkspaceSummary } from "../contracts.js";
import type {
  ApprovalsGetSettingsParams,
  ApprovalsGetSettingsResult,
  ApprovalsUpdateSettingsParams,
  ApprovalsUpdateSettingsResult,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { isExistingUninitializedWorkspaceDir } from "../onboarding.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

export interface ApprovalsServiceOptions {
  readonly refreshRuntime?: (workspacePath: string) => WorkspaceRuntime;
  readonly transcriptVerificationSupported?: boolean;
  readonly harness?: string;
}

function resolveTranscriptSupportFlag(
  options: ApprovalsServiceOptions,
): boolean | undefined {
  if (options.transcriptVerificationSupported !== undefined) {
    return options.transcriptVerificationSupported;
  }
  if (options.harness !== undefined) {
    return isTranscriptVerificationSupported(options.harness);
  }
  return undefined;
}

/**
 * `approvals.getSettings`: returns the active `ApprovalSettingsConfig`, computed
 * `effectiveByCategory` map, and immutable `hardFloorReasons`.
 */
export function approvalsGetSettings(
  runtime: WorkspaceRuntime,
  _params: ApprovalsGetSettingsParams,
  signal?: AbortSignal,
  options: ApprovalsServiceOptions = {},
): ApprovalsGetSettingsResult {
  assertNotAborted(signal);
  const workspacePath = path.resolve(runtime.workspacePath);
  const transcriptVerificationSupported = resolveTranscriptSupportFlag(options);

  if (isExistingUninitializedWorkspaceDir(workspacePath)) {
    const uninitialized = createUninitializedWorkspaceSummary({ workspacePath });
    const settings = { preset: DEFAULT_APPROVAL_PRESET };
    return {
      workspaceId: uninitialized.workspaceId,
      settings,
      effectiveByCategory: resolveEffectiveApprovalMap(settings),
      hardFloorReasons: ALWAYS_INBOX_HARD_FLOOR_REASONS,
      ...(transcriptVerificationSupported !== undefined
        ? { transcriptVerificationSupported }
        : {}),
    };
  }

  const snapshot = runtime.readSnapshot();
  assertNotAborted(signal);
  const settings = readApprovalSettings(workspacePath, snapshot.manifest);
  return {
    workspaceId: snapshot.manifest.workspace.id,
    settings,
    effectiveByCategory: resolveEffectiveApprovalMap(settings),
    hardFloorReasons: ALWAYS_INBOX_HARD_FLOOR_REASONS,
    ...(transcriptVerificationSupported !== undefined
      ? { transcriptVerificationSupported }
      : {}),
  };
}

/**
 * `approvals.updateSettings`: validates and atomically persists preset / category overrides into
 * `.wikiwiz/config.yaml`, refreshes the runtime when provided, and returns the updated state.
 */
export function approvalsUpdateSettings(
  runtime: WorkspaceRuntime,
  params: ApprovalsUpdateSettingsParams,
  signal?: AbortSignal,
  options: ApprovalsServiceOptions = {},
): ApprovalsUpdateSettingsResult {
  assertNotAborted(signal);
  const workspacePath = path.resolve(runtime.workspacePath);
  if (isExistingUninitializedWorkspaceDir(workspacePath)) {
    throw validationError(
      "approvals.updateSettings requires an initialized WikiWiz workspace (.wikiwiz/config.yaml).",
      { workspacePath },
    );
  }

  const snapshot = runtime.readSnapshot();
  assertNotAborted(signal);
  const current = readApprovalSettings(workspacePath, snapshot.manifest);
  const nextSettings = validateApprovalSettingsUpdate(current, params);
  const configPath = writeApprovalSettings(workspacePath, nextSettings);

  const refreshedRuntime = options.refreshRuntime
    ? options.refreshRuntime(workspacePath)
    : runtime;
  const refreshedSnapshot = refreshedRuntime.readSnapshot();
  const transcriptVerificationSupported = resolveTranscriptSupportFlag(options);

  return {
    workspaceId: refreshedSnapshot.manifest.workspace.id,
    settings: nextSettings,
    effectiveByCategory: resolveEffectiveApprovalMap(nextSettings),
    hardFloorReasons: ALWAYS_INBOX_HARD_FLOOR_REASONS,
    ...(transcriptVerificationSupported !== undefined
      ? { transcriptVerificationSupported }
      : {}),
    configPath,
  };
}
