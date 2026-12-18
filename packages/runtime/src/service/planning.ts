/**
 * `workspace.configurePlanning` Host RPC handler (`D016`, `WOS-111`).
 *
 * Zero-YAML companion short-term planner configuration:
 * 1. Validates every field of `params.planning` against the locked `WorkspacePlanningConfig`
 *    contract (rejecting unsafe URI schemes, invalid modes/presets, or live adapters in
 *    `knowledge-only` mode).
 * 2. Rewrites `.wikiwiz/config.yaml` atomically via `serializeWorkspaceManifest` after verifying
 *    clean round-trip parsing.
 * 3. Refreshes the cached `WorkspaceRuntime` and returns the updated planning snapshot plus
 *    recomputed `WorkspaceSummary` (preserving strict `D014` 0-network privacy).
 */

import fs from "node:fs";
import path from "node:path";

import {
  isWorkspacePlanningMode,
  isWorkspacePlanningPreset,
  parseWorkspaceManifest,
  serializeWorkspaceManifest,
  WORKSPACE_PLANNING_MODES,
  WORKSPACE_PLANNING_PRESETS,
} from "@wikiwiz/core";
import type {
  WorkspaceManifest,
  WorkspacePlanningAdapter,
  WorkspacePlanningConfig,
  WorkspacePlanningPreset,
} from "@wikiwiz/core";

import type {
  WorkspaceConfigurePlanningParams,
  WorkspaceConfigurePlanningResult,
} from "../contracts.js";
import { internalError, validationError } from "../errors.js";
import { hasOnboardingWorkspaceManifest } from "../onboarding.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { WORKSPACE_MANIFEST_RELATIVE_PATH } from "../workspace-registry.js";
import { workspaceStatus } from "./workspace.js";
import type { WorkspaceStatusOptions } from "./workspace.js";

const VALID_URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/iu;
const FORBIDDEN_URI_SCHEMES: ReadonlySet<string> = new Set([
  "javascript",
  "data",
  "vbscript",
  "file",
]);
const VALID_KEY_TOKEN_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/u;
const VALID_ADAPTER_PATTERN = /^[a-z][a-z0-9+.-]*$/u;

export interface ConfigurePlanningOptions extends WorkspaceStatusOptions {
  readonly refreshRuntime: (workspacePath: string) => WorkspaceRuntime;
  readonly additionalWorkspacePaths?: () => readonly string[];
}

function readOptionalTrimmedString(
  raw: unknown,
  fieldName: string,
  maxLength = 80,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw validationError(`workspace.configurePlanning \`${fieldName}\` must be a string.`, {
      field: fieldName,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (/[\r\n]/u.test(trimmed)) {
    throw validationError(`workspace.configurePlanning \`${fieldName}\` must be single-line.`, {
      field: fieldName,
    });
  }
  if (trimmed.length > maxLength) {
    throw validationError(
      `workspace.configurePlanning \`${fieldName}\` must be at most ${maxLength} characters.`,
      { field: fieldName },
    );
  }
  return trimmed;
}

function readOptionalStringArray(
  raw: unknown,
  fieldName: string,
  normalizeItem: (entry: string, index: number) => string,
): readonly string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw validationError(
      `workspace.configurePlanning \`${fieldName}\` must be an array of strings.`,
      { field: fieldName },
    );
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (typeof item !== "string") {
      throw validationError(
        `workspace.configurePlanning \`${fieldName}[${i}]\` must be a string.`,
        { field: fieldName, index: i },
      );
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const value = normalizeItem(trimmed, i);
    if (!seen.has(value)) {
      seen.add(value);
      normalized.push(value);
    }
  }
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * Validates and normalizes an incoming `WorkspacePlanningConfig` payload before persisting it to
 * `.wikiwiz/config.yaml`.
 */
export function validateWorkspacePlanningConfig(raw: unknown): WorkspacePlanningConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw validationError("workspace.configurePlanning requires a `planning` object.");
  }
  const rec = raw as Record<string, unknown>;

  if (!isWorkspacePlanningMode(rec["mode"])) {
    throw validationError(
      `workspace.configurePlanning \`planning.mode\` must be one of: ${WORKSPACE_PLANNING_MODES.join(", ")}.`,
      { mode: rec["mode"] },
    );
  }
  const mode = rec["mode"];

  let preset: WorkspacePlanningPreset | undefined;
  if (rec["preset"] !== undefined) {
    if (!isWorkspacePlanningPreset(rec["preset"])) {
      throw validationError(
        `workspace.configurePlanning \`planning.preset\` must be one of: ${WORKSPACE_PLANNING_PRESETS.join(", ")}.`,
        { preset: rec["preset"] },
      );
    }
    preset = rec["preset"];
  }

  const trackerLabel = readOptionalTrimmedString(rec["trackerLabel"], "planning.trackerLabel", 64);

  const uriSchemes = readOptionalStringArray(rec["uriSchemes"], "planning.uriSchemes", (entry, index) => {
    const scheme = entry.toLowerCase();
    if (!VALID_URI_SCHEME_PATTERN.test(scheme)) {
      throw validationError(
        `workspace.configurePlanning \`planning.uriSchemes[${index}]\` is not a valid URI scheme: "${entry}".`,
        { scheme: entry },
      );
    }
    if (FORBIDDEN_URI_SCHEMES.has(scheme)) {
      throw validationError(
        `workspace.configurePlanning \`planning.uriSchemes[${index}]\` forbids unsafe scheme "${scheme}".`,
        { scheme },
      );
    }
    return scheme;
  });

  const issueKeyPrefixes = readOptionalStringArray(
    rec["issueKeyPrefixes"],
    "planning.issueKeyPrefixes",
    (entry, index) => {
      if (!VALID_KEY_TOKEN_PATTERN.test(entry)) {
        throw validationError(
          `workspace.configurePlanning \`planning.issueKeyPrefixes[${index}]\` must be an alphanumeric key prefix: "${entry}".`,
          { prefix: entry },
        );
      }
      return entry;
    },
  );

  const rawTeamKey = readOptionalTrimmedString(rec["teamKey"], "planning.teamKey", 32);
  if (rawTeamKey !== undefined && !VALID_KEY_TOKEN_PATTERN.test(rawTeamKey)) {
    throw validationError(
      `workspace.configurePlanning \`planning.teamKey\` must be an alphanumeric team key: "${rawTeamKey}".`,
      { teamKey: rawTeamKey },
    );
  }

  const mcpCreateTools = readOptionalStringArray(
    rec["mcpCreateTools"],
    "planning.mcpCreateTools",
    (entry, index) => {
      if (/[\r\n\t]/u.test(entry) || entry.length > 128) {
        throw validationError(
          `workspace.configurePlanning \`planning.mcpCreateTools[${index}]\` must be a single-line tool name or glob (<= 128 chars).`,
          { index },
        );
      }
      return entry;
    },
  );

  const rawAdapter = readOptionalTrimmedString(rec["adapter"], "planning.adapter", 48);
  let adapter: WorkspacePlanningAdapter | undefined;
  if (rawAdapter !== undefined) {
    const normalizedAdapter = rawAdapter.toLowerCase();
    if (!VALID_ADAPTER_PATTERN.test(normalizedAdapter)) {
      throw validationError(
        `workspace.configurePlanning \`planning.adapter\` must be a lowercase adapter identifier: "${rawAdapter}".`,
        { adapter: rawAdapter },
      );
    }
    if (mode === "knowledge-only" && normalizedAdapter !== "none") {
      throw validationError(
        'workspace.configurePlanning cannot enable a live tracker adapter when `planning.mode` is "knowledge-only".',
        { mode, adapter: normalizedAdapter },
      );
    }
    adapter = normalizedAdapter;
  }

  return {
    mode,
    ...(preset !== undefined ? { preset } : {}),
    ...(trackerLabel !== undefined ? { trackerLabel } : {}),
    ...(uriSchemes !== undefined ? { uriSchemes } : {}),
    ...(issueKeyPrefixes !== undefined ? { issueKeyPrefixes } : {}),
    ...(rawTeamKey !== undefined ? { teamKey: rawTeamKey } : {}),
    ...(mcpCreateTools !== undefined ? { mcpCreateTools } : {}),
    ...(adapter !== undefined ? { adapter } : {}),
  };
}

function writeManifestAtomically(manifestPath: string, serializedYaml: string): void {
  const dir = path.dirname(manifestPath);
  const tempPath = path.join(dir, `.config.yaml.tmp.${process.pid}.${Date.now()}`);
  try {
    fs.writeFileSync(tempPath, serializedYaml, "utf8");
    fs.renameSync(tempPath, manifestPath);
  } catch (error) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup.
    }
    throw internalError(
      `Failed to write ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Validates and persists `params.planning` into `.wikiwiz/config.yaml`, refreshes the runtime,
 * and returns the updated planning snapshot alongside the fresh `WorkspaceSummary`.
 */
export function workspaceConfigurePlanning(
  runtime: WorkspaceRuntime,
  params: WorkspaceConfigurePlanningParams,
  signal: AbortSignal | undefined,
  options: ConfigurePlanningOptions,
): WorkspaceConfigurePlanningResult {
  assertNotAborted(signal);
  const workspacePath = path.resolve(runtime.workspacePath);
  if (!hasOnboardingWorkspaceManifest(workspacePath)) {
    throw validationError(
      "workspace.configurePlanning requires an initialized WikiWiz workspace (.wikiwiz/config.yaml).",
      { workspacePath },
    );
  }

  const planning = validateWorkspacePlanningConfig(params?.planning);
  const snapshot = runtime.readSnapshot();
  assertNotAborted(signal);

  const updatedManifest: WorkspaceManifest = {
    ...snapshot.manifest,
    planning,
  };
  const serialized = serializeWorkspaceManifest(updatedManifest);
  const roundTrip = parseWorkspaceManifest(serialized);
  if (roundTrip.manifest === null) {
    throw internalError("Serialized planning manifest failed round-trip validation.", {
      diagnostics: roundTrip.diagnostics,
    });
  }

  const configPath = path.join(workspacePath, WORKSPACE_MANIFEST_RELATIVE_PATH);
  writeManifestAtomically(configPath, serialized);
  assertNotAborted(signal);

  const refreshedRuntime = options.refreshRuntime(workspacePath);
  const status = workspaceStatus(
    refreshedRuntime,
    { workspacePath },
    signal,
    options.additionalWorkspacePaths,
    {
      ...(options.registryPath !== undefined ? { registryPath: options.registryPath } : {}),
      dshSiloHint: options.dshSiloHint ?? null,
    },
  );

  return {
    workspacePath,
    configPath,
    planning,
    workspace: {
      ...status.currentWorkspace,
      planning,
    },
  };
}
