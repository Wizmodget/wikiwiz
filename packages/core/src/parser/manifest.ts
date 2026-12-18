/**
 * `.wikiwiz/config.yaml` -> `WorkspaceManifest` normalization (`WOS-9`).
 *
 * The YAML subset parser owns syntax; this module owns manifest schema validation.
 * Rules (`spec-node-anatomy-and-ontology`, `D001` hybrid storage):
 *
 * - snake_case YAML keys map to the locked camelCase `WorkspaceManifest` contract.
 * - Defaults: `workspace.role` -> `"product-workspace"`, `workspace.nodes_dir` ->
 *   `"wiki"`, `storage.canonical_ref` -> `"refs/heads/main"`.
 * - Optional `D015` `storage.ratification_commit_mode` (`"manual" | "commit-on-ratify" |
 *   "wiki-branch"`), defaulting to invariant `default_ratification_commit_mode=manual`; an invalid
 *   value is a loud `INVALID_MANIFEST` error rather than a silent fallback.
 * - Optional `D012` boundary fields (`WOS-78` / `WOS-80`): `workspace.boundary_mode`
 *   (`"walled-garden" | "inherits" | "peers"`), `workspace.silo_id`,
 *   `workspace.collection_id`, and `workspace.peers` (array of non-empty vault path
 *   strings). Pre-`D012` manifests remain valid: `resolveEffectiveBoundaryMode(...)`
 *   derives `"inherits"` / `"peers"` from `inherits_from` / `peers` and defaults to
 *   `"walled-garden"`. An empty `peers` array is equivalent to omitting it.
 * - Every required schema field that is missing or invalid produces exactly one
 *   `INVALID_MANIFEST` error (with the best-known frontmatter line) and the whole
 *   manifest is rejected (`manifest: null`). Unknown keys are ignored for forward
 *   compatibility.
 *
 * `serializeWorkspaceManifest(manifest)` is the deterministic inverse: it renders a clean,
 * human-readable `.wikiwiz/config.yaml` that `parseWorkspaceManifest` reads back to a
 * deep-equal `WorkspaceManifest` (used by `workspace.configureBoundary` so users never
 * hand-edit YAML).
 *
 * - `YAML_SYNTAX_ERROR` diagnostics are propagated verbatim; any syntax error makes
 *   the manifest unusable (`manifest: null`) while still returning diagnostics.
 *
 * The function never throws.
 */

import {
  APPROVAL_CATEGORIES,
  APPROVAL_CATEGORY_ACTIONS,
  APPROVAL_PRESETS,
  BACKUP_SCOPES,
  DEFAULT_APPROVAL_PRESET,
  DEFAULT_RATIFICATION_COMMIT_MODE,
  DEFAULT_WORKSPACE_PLANNING_MODE,
  IN_REPO_HISTORY_MODES,
  isApprovalCategory,
  isApprovalCategoryAction,
  isApprovalPreset,
  isBackupScope,
  isInRepoHistoryMode,
  isRatificationCommitMode,
  isStorageMode,
  isWorkspacePlanningMode,
  isWorkspacePlanningPreset,
  ONTOLOGY_PACK_IDS,
  RATIFICATION_COMMIT_MODES,
  STORAGE_MODES,
  VAULT_ROLES,
  WORKSPACE_BOUNDARY_MODES,
  WORKSPACE_PLANNING_MODES,
  WORKSPACE_PLANNING_PRESETS,
} from "../contracts/index.js";
import type {
  ApprovalCategory,
  ApprovalCategoryAction,
  ApprovalPreset,
  ApprovalSettingsConfig,
  BackupScope,
  InRepoHistoryMode,
  NodeDiagnostic,
  OntologyPackId,
  RatificationCommitMode,
  StorageMode,
  VaultRole,
  WorkspaceBackupConfig,
  WorkspaceBoundaryMode,
  WorkspaceConnectionEdge,
  WorkspaceManifest,
  WorkspacePlanningAdapter,
  WorkspacePlanningConfig,
  WorkspacePlanningMode,
  WorkspacePlanningPreset,
} from "../contracts/index.js";
import type {
  ParseManifestOptions,
  ParseWorkspaceManifestResult,
  YamlMapping,
  YamlValue,
} from "./types.js";
import { parseYamlDocument } from "./yaml.js";

const DEFAULT_RELATIVE_PATH = ".wikiwiz/config.yaml";
const DEFAULT_VAULT_ROLE: VaultRole = "product-workspace";
const DEFAULT_NODES_DIR = "wiki";
const DEFAULT_CANONICAL_REF = "refs/heads/main";

const VAULT_ROLE_VALUES: ReadonlySet<string> = new Set(VAULT_ROLES);
const ONTOLOGY_PACK_VALUE_SET: ReadonlySet<string> = new Set(ONTOLOGY_PACK_IDS);
const WORKSPACE_BOUNDARY_MODE_VALUES: ReadonlySet<string> = new Set(WORKSPACE_BOUNDARY_MODES);

function isYamlMapping(value: YamlValue | undefined): value is YamlMapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getNested(root: YamlMapping, path: readonly string[]): YamlValue | undefined {
  let current: YamlValue = root;
  for (const segment of path) {
    if (!isYamlMapping(current) || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function nonEmptyString(value: YamlValue | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function parseWorkspaceManifest(
  rawYaml: string,
  options?: ParseManifestOptions,
): ParseWorkspaceManifestResult {
  const relativePath = options?.relativePath ?? DEFAULT_RELATIVE_PATH;
  const yaml = parseYamlDocument(rawYaml, { relativePath });
  const diagnostics: NodeDiagnostic[] = [...yaml.diagnostics];

  const hasSyntaxError = yaml.diagnostics.some(
    (diagnostic) => diagnostic.code === "YAML_SYNTAX_ERROR",
  );
  if (hasSyntaxError) {
    return { manifest: null, diagnostics };
  }

  const keyLines = yaml.keyLines;
  const root = yaml.value;
  const schemaErrors: NodeDiagnostic[] = [];

  const error = (message: string, linePath: string): void => {
    const line = keyLines.get(linePath);
    schemaErrors.push({
      code: "INVALID_MANIFEST",
      severity: "error",
      message,
      ...(line !== undefined ? { line } : {}),
      relativePath,
    });
  };
  const readString = (path: readonly string[]): string | undefined =>
    nonEmptyString(getNested(root, path));

  const schemaVersion = readString(["schema_version"]);
  if (schemaVersion === undefined) {
    error('"schema_version" must be a non-empty string', "schema_version");
  }

  const workspaceId = readString(["workspace", "id"]);
  if (workspaceId === undefined) {
    error('"workspace.id" must be a non-empty string', "workspace.id");
  }

  const workspaceName = readString(["workspace", "name"]);
  if (workspaceName === undefined) {
    error('"workspace.name" must be a non-empty string', "workspace.name");
  }

  const roleValue = getNested(root, ["workspace", "role"]);
  let role: VaultRole = DEFAULT_VAULT_ROLE;
  if (roleValue !== undefined) {
    if (typeof roleValue === "string" && VAULT_ROLE_VALUES.has(roleValue)) {
      role = roleValue as VaultRole;
    } else {
      error(
        `"workspace.role" must be one of: ${VAULT_ROLES.join(", ")}`,
        "workspace.role",
      );
    }
  }

  const inheritsFromValue = getNested(root, ["workspace", "inherits_from"]);
  let inheritsFrom: string | undefined;
  if (inheritsFromValue !== undefined) {
    const parsed = nonEmptyString(inheritsFromValue);
    if (parsed === undefined) {
      error(
        '"workspace.inherits_from" must be a non-empty string when present',
        "workspace.inherits_from",
      );
    } else {
      inheritsFrom = parsed;
    }
  }

  // `D012` explicit boundary mode. Absent keeps pre-`D012` manifests valid; an explicitly
  // present but invalid value is a loud manifest error rather than a silent fallback.
  const boundaryModeValue = getNested(root, ["workspace", "boundary_mode"]);
  let boundaryMode: WorkspaceBoundaryMode | undefined;
  if (boundaryModeValue !== undefined) {
    if (
      typeof boundaryModeValue === "string" &&
      WORKSPACE_BOUNDARY_MODE_VALUES.has(boundaryModeValue)
    ) {
      boundaryMode = boundaryModeValue as WorkspaceBoundaryMode;
    } else {
      error(
        `"workspace.boundary_mode" must be one of: ${WORKSPACE_BOUNDARY_MODES.join(", ")}`,
        "workspace.boundary_mode",
      );
    }
  }

  const readOptionalWorkspaceString = (key: string): string | undefined => {
    const value = getNested(root, ["workspace", key]);
    if (value === undefined) {
      return undefined;
    }
    const parsed = nonEmptyString(value);
    if (parsed === undefined) {
      error(`"workspace.${key}" must be a non-empty string when present`, `workspace.${key}`);
      return undefined;
    }
    return parsed;
  };

  const siloId = readOptionalWorkspaceString("silo_id");
  const collectionId = readOptionalWorkspaceString("collection_id");

  // `peers` is an opt-in sibling-vault list (`D012`). A configured but empty list is
  // normalized to "absent" so it never changes the effective boundary mode.
  const peersValue = getNested(root, ["workspace", "peers"]);
  let peers: readonly string[] | undefined;
  if (peersValue !== undefined) {
    if (!Array.isArray(peersValue)) {
      error(
        '"workspace.peers" must be an array of non-empty vault path strings',
        "workspace.peers",
      );
    } else {
      const validPeers: string[] = [];
      let firstInvalidPath: string | undefined;
      for (let i = 0; i < peersValue.length; i += 1) {
        const peer = peersValue[i];
        if (typeof peer === "string" && peer.trim().length > 0) {
          validPeers.push(peer);
        } else if (firstInvalidPath === undefined) {
          firstInvalidPath = `workspace.peers[${i}]`;
        }
      }
      if (firstInvalidPath !== undefined) {
        error(
          '"workspace.peers" members must be non-empty strings',
          firstInvalidPath,
        );
      } else if (validPeers.length > 0) {
        peers = validPeers;
      }
    }
  }

  // `nodes_dir` / `canonical_ref` default only when ABSENT; an explicitly present but
  // invalid value is a loud manifest error rather than a silent fallback.
  const nodesDirValue = getNested(root, ["workspace", "nodes_dir"]);
  let nodesDir = DEFAULT_NODES_DIR;
  if (nodesDirValue !== undefined) {
    const parsed = nonEmptyString(nodesDirValue);
    if (parsed === undefined) {
      error('"workspace.nodes_dir" must be a non-empty string when present', "workspace.nodes_dir");
    } else {
      nodesDir = parsed;
    }
  }
  const canonicalRefValue = getNested(root, ["storage", "canonical_ref"]);
  let canonicalRef = DEFAULT_CANONICAL_REF;
  if (canonicalRefValue !== undefined) {
    const parsed = nonEmptyString(canonicalRefValue);
    if (parsed === undefined) {
      error('"storage.canonical_ref" must be a non-empty string when present', "storage.canonical_ref");
    } else {
      canonicalRef = parsed;
    }
  }

  const derivedIndex = readString(["storage", "derived_index"]);
  if (derivedIndex === undefined) {
    error('"storage.derived_index" must be a non-empty string', "storage.derived_index");
  }
  const stagingStore = readString(["storage", "staging_store"]);
  if (stagingStore === undefined) {
    error('"storage.staging_store" must be a non-empty string', "storage.staging_store");
  }
  const telemetryStore = readString(["storage", "telemetry_store"]);
  if (telemetryStore === undefined) {
    error('"storage.telemetry_store" must be a non-empty string', "storage.telemetry_store");
  }

  // `D015`: ratification commit policy (plus `commit_mode` fallback alias). Defaults only when
  // ABSENT; an explicitly present but invalid value is a loud manifest error.
  const ratificationCommitModeValue = getNested(root, ["storage", "ratification_commit_mode"]);
  const commitModeAliasValue = getNested(root, ["storage", "commit_mode"]);
  let ratificationCommitMode: RatificationCommitMode = DEFAULT_RATIFICATION_COMMIT_MODE;
  if (ratificationCommitModeValue !== undefined) {
    if (!isRatificationCommitMode(ratificationCommitModeValue)) {
      error(
        `"storage.ratification_commit_mode" must be one of: ${RATIFICATION_COMMIT_MODES.join(", ")}`,
        "storage.ratification_commit_mode",
      );
    } else {
      ratificationCommitMode = ratificationCommitModeValue;
    }
  } else if (commitModeAliasValue !== undefined) {
    if (!isRatificationCommitMode(commitModeAliasValue)) {
      error(
        `"storage.commit_mode" must be one of: ${RATIFICATION_COMMIT_MODES.join(", ")}`,
        "storage.commit_mode",
      );
    } else {
      ratificationCommitMode = commitModeAliasValue;
    }
  }

  // `D018`: decoupled storage mode, in-repo history policy, managed vault path, and backup config.
  const storageModeValue = getNested(root, ["storage", "mode"]);
  let storageMode: StorageMode | undefined;
  if (storageModeValue !== undefined) {
    if (isStorageMode(storageModeValue)) {
      storageMode = storageModeValue;
    } else {
      error(
        `"storage.mode" must be one of: ${STORAGE_MODES.join(", ")}`,
        "storage.mode",
      );
    }
  }

  const inRepoHistoryModeValue = getNested(root, ["storage", "in_repo_history_mode"]);
  let inRepoHistoryMode: InRepoHistoryMode | undefined;
  if (inRepoHistoryModeValue !== undefined) {
    if (isInRepoHistoryMode(inRepoHistoryModeValue)) {
      inRepoHistoryMode = inRepoHistoryModeValue;
    } else {
      error(
        `"storage.in_repo_history_mode" must be one of: ${IN_REPO_HISTORY_MODES.join(", ")}`,
        "storage.in_repo_history_mode",
      );
    }
  }

  const managedVaultPathValue = getNested(root, ["storage", "managed_vault_path"]);
  let managedVaultPath: string | undefined;
  if (managedVaultPathValue !== undefined) {
    const parsed = nonEmptyString(managedVaultPathValue);
    if (parsed === undefined) {
      error(
        '"storage.managed_vault_path" must be a non-empty string when present',
        "storage.managed_vault_path",
      );
    } else {
      managedVaultPath = parsed;
    }
  }

  const pendingGitInitChoiceValue = getNested(root, ["storage", "pending_git_init_choice"]);
  let pendingGitInitChoice: boolean | undefined;
  if (pendingGitInitChoiceValue !== undefined) {
    if (typeof pendingGitInitChoiceValue === "boolean") {
      pendingGitInitChoice = pendingGitInitChoiceValue;
    } else {
      error(
        '"storage.pending_git_init_choice" must be a boolean when present',
        "storage.pending_git_init_choice",
      );
    }
  }

  const backupValue = getNested(root, ["storage", "backup"]);
  let backup: WorkspaceBackupConfig | undefined;
  if (backupValue !== undefined) {
    if (!isYamlMapping(backupValue)) {
      error('"storage.backup" must be a mapping when present', "storage.backup");
    } else {
      const enabledVal = getNested(root, ["storage", "backup", "enabled"]);
      let enabled = false;
      if (typeof enabledVal === "boolean") {
        enabled = enabledVal;
      } else {
        error(
          '"storage.backup.enabled" must be a boolean',
          "storage.backup.enabled",
        );
      }

      const scopeVal = getNested(root, ["storage", "backup", "scope"]);
      let scope: BackupScope = "unified";
      if (isBackupScope(scopeVal)) {
        scope = scopeVal;
      } else {
        error(
          `"storage.backup.scope" must be one of: ${BACKUP_SCOPES.join(", ")}`,
          "storage.backup.scope",
        );
      }

      const readBackupOptionalString = (key: string): string | undefined => {
        const val = getNested(root, ["storage", "backup", key]);
        if (val === undefined) {
          return undefined;
        }
        const parsed = nonEmptyString(val);
        if (parsed === undefined) {
          error(
            `"storage.backup.${key}" must be a non-empty string when present`,
            `storage.backup.${key}`,
          );
          return undefined;
        }
        return parsed;
      };

      const remoteUrl = readBackupOptionalString("remote_url");
      const branch = readBackupOptionalString("branch");
      const vaultSlug = readBackupOptionalString("vault_slug");

      backup = {
        enabled,
        scope,
        ...(remoteUrl !== undefined ? { remoteUrl } : {}),
        ...(branch !== undefined ? { branch } : {}),
        ...(vaultSlug !== undefined ? { vaultSlug } : {}),
      };
    }
  }

  const packsValue = getNested(root, ["ontology", "packs"]);
  let packs: readonly OntologyPackId[] | undefined;
  if (!Array.isArray(packsValue) || packsValue.length === 0) {
    error(
      `"ontology.packs" must be a non-empty array containing only: ${ONTOLOGY_PACK_IDS.join(", ")}`,
      "ontology.packs",
    );
  } else {
    const validPacks: OntologyPackId[] = [];
    let firstInvalidPath: string | undefined;
    for (let i = 0; i < packsValue.length; i += 1) {
      const pack = packsValue[i];
      if (typeof pack === "string" && ONTOLOGY_PACK_VALUE_SET.has(pack)) {
        validPacks.push(pack as OntologyPackId);
      } else if (firstInvalidPath === undefined) {
        firstInvalidPath = `ontology.packs[${i}]`;
      }
    }
    if (firstInvalidPath !== undefined) {
      error(
        `"ontology.packs" members must be one of: ${ONTOLOGY_PACK_IDS.join(", ")}`,
        firstInvalidPath,
      );
    } else {
      packs = validPacks;
    }
  }

  const frontierPosture = readString(["model_tiers", "frontier", "posture"]);
  if (frontierPosture === undefined) {
    error(
      '"model_tiers.frontier.posture" must be a non-empty string',
      "model_tiers.frontier.posture",
    );
  }
  const economyPosture = readString(["model_tiers", "economy", "posture"]);
  if (economyPosture === undefined) {
    error(
      '"model_tiers.economy.posture" must be a non-empty string',
      "model_tiers.economy.posture",
    );
  }

  // Optional `D016` `planning` section. Omitting it preserves backward compatibility with
  // pre-`D016` manifests; explicitly present invalid fields fail loudly with `INVALID_MANIFEST`.
  const planningValue = getNested(root, ["planning"]);
  let planning: WorkspacePlanningConfig | undefined;
  if (planningValue !== undefined) {
    if (!isYamlMapping(planningValue)) {
      error('"planning" must be a mapping when present', "planning");
    } else {
      const readOptionalPlanningString = (key: string): string | undefined => {
        const value = getNested(root, ["planning", key]);
        if (value === undefined) {
          return undefined;
        }
        const parsed = nonEmptyString(value);
        if (parsed === undefined) {
          error(`"planning.${key}" must be a non-empty string when present`, `planning.${key}`);
          return undefined;
        }
        return parsed;
      };

      const readOptionalPlanningStringArray = (key: string): readonly string[] | undefined => {
        const value = getNested(root, ["planning", key]);
        if (value === undefined) {
          return undefined;
        }
        if (!Array.isArray(value)) {
          error(
            `"planning.${key}" must be an array of non-empty strings when present`,
            `planning.${key}`,
          );
          return undefined;
        }
        const validEntries: string[] = [];
        let firstInvalidPath: string | undefined;
        for (let i = 0; i < value.length; i += 1) {
          const item = value[i];
          if (typeof item === "string" && item.trim().length > 0) {
            validEntries.push(item);
          } else if (firstInvalidPath === undefined) {
            firstInvalidPath = `planning.${key}[${i}]`;
          }
        }
        if (firstInvalidPath !== undefined) {
          error(`"planning.${key}" members must be non-empty strings`, firstInvalidPath);
          return undefined;
        }
        return validEntries.length > 0 ? validEntries : undefined;
      };

      const modeValue = getNested(root, ["planning", "mode"]);
      let planningMode: WorkspacePlanningMode = DEFAULT_WORKSPACE_PLANNING_MODE;
      if (modeValue !== undefined) {
        if (isWorkspacePlanningMode(modeValue)) {
          planningMode = modeValue;
        } else {
          error(
            `"planning.mode" must be one of: ${WORKSPACE_PLANNING_MODES.join(", ")}`,
            "planning.mode",
          );
        }
      }

      const presetValue = getNested(root, ["planning", "preset"]);
      let planningPreset: WorkspacePlanningPreset | undefined;
      if (presetValue !== undefined) {
        if (isWorkspacePlanningPreset(presetValue)) {
          planningPreset = presetValue;
        } else {
          error(
            `"planning.preset" must be one of: ${WORKSPACE_PLANNING_PRESETS.join(", ")}`,
            "planning.preset",
          );
        }
      }

      const trackerLabel = readOptionalPlanningString("tracker_label");
      const uriSchemes = readOptionalPlanningStringArray("uri_schemes");
      const issueKeyPrefixes = readOptionalPlanningStringArray("issue_key_prefixes");
      const teamKey = readOptionalPlanningString("team_key");
      const mcpCreateTools = readOptionalPlanningStringArray("mcp_create_tools");
      const adapter = readOptionalPlanningString("adapter") as WorkspacePlanningAdapter | undefined;

      planning = {
        mode: planningMode,
        ...(planningPreset !== undefined ? { preset: planningPreset } : {}),
        ...(trackerLabel !== undefined ? { trackerLabel } : {}),
        ...(uriSchemes !== undefined ? { uriSchemes } : {}),
        ...(issueKeyPrefixes !== undefined ? { issueKeyPrefixes } : {}),
        ...(teamKey !== undefined ? { teamKey } : {}),
        ...(mcpCreateTools !== undefined ? { mcpCreateTools } : {}),
        ...(adapter !== undefined ? { adapter } : {}),
      };
    }
  }

  // Optional `D019` `approvals` section.
  const approvalsValue = getNested(root, ["approvals"]);
  let approvals: ApprovalSettingsConfig | undefined;
  if (approvalsValue !== undefined) {
    if (!isYamlMapping(approvalsValue)) {
      error('"approvals" must be a mapping when present', "approvals");
    } else {
      const presetValue = getNested(root, ["approvals", "preset"]);
      let preset: ApprovalPreset = DEFAULT_APPROVAL_PRESET;
      if (presetValue !== undefined) {
        if (isApprovalPreset(presetValue)) {
          preset = presetValue;
        } else {
          error(
            `"approvals.preset" must be one of: ${APPROVAL_PRESETS.join(", ")}`,
            "approvals.preset",
          );
        }
      }

      const overridesValue = getNested(root, ["approvals", "category_overrides"]);
      let categoryOverrides: Partial<Record<ApprovalCategory, ApprovalCategoryAction>> | undefined;
      if (overridesValue !== undefined) {
        if (!isYamlMapping(overridesValue)) {
          error(
            '"approvals.category_overrides" must be a mapping when present',
            "approvals.category_overrides",
          );
        } else {
          const parsedOverrides: Partial<Record<ApprovalCategory, ApprovalCategoryAction>> = {};
          for (const [catKey, actionVal] of Object.entries(overridesValue)) {
            if (!isApprovalCategory(catKey)) {
              error(
                `"approvals.category_overrides.${catKey}" is not a valid approval category (${APPROVAL_CATEGORIES.join(", ")})`,
                `approvals.category_overrides.${catKey}`,
              );
              continue;
            }
            if (!isApprovalCategoryAction(actionVal)) {
              error(
                `"approvals.category_overrides.${catKey}" must be one of: ${APPROVAL_CATEGORY_ACTIONS.join(", ")}`,
                `approvals.category_overrides.${catKey}`,
              );
              continue;
            }
            parsedOverrides[catKey] = actionVal;
          }
          if (Object.keys(parsedOverrides).length > 0) {
            categoryOverrides = parsedOverrides;
          }
        }
      }

      approvals = {
        preset,
        ...(categoryOverrides !== undefined ? { categoryOverrides } : {}),
      };
    }
  }

  // Optional `D021` / `D024` `connections` section (keyed mapping of directional 1-hop edges).
  const connectionsValue = getNested(root, ["connections"]);
  let connections: readonly WorkspaceConnectionEdge[] | undefined;
  if (connectionsValue !== undefined) {
    if (Array.isArray(connectionsValue) && connectionsValue.length === 0) {
      connections = undefined;
    } else if (!isYamlMapping(connectionsValue)) {
      error('"connections" must be a mapping when present', "connections");
    } else {
      const parsedEdges: WorkspaceConnectionEdge[] = [];
      for (const [entryKey, entryValue] of Object.entries(connectionsValue)) {
        const entryPath = `connections.${entryKey}`;
        if (!isYamlMapping(entryValue)) {
          error(`"${entryPath}" must be a mapping`, entryPath);
          continue;
        }
        const rawTargetId = getNested(root, ["connections", entryKey, "target_workspace_id"]);
        let targetWorkspaceId: string | undefined;
        if (rawTargetId === undefined) {
          targetWorkspaceId = nonEmptyString(entryKey);
        } else {
          targetWorkspaceId = nonEmptyString(rawTargetId);
          if (targetWorkspaceId === undefined) {
            error(
              `"${entryPath}.target_workspace_id" must be a non-empty string when present`,
              `${entryPath}.target_workspace_id`,
            );
          }
        }
        if (targetWorkspaceId === undefined) {
          error(`"${entryPath}" requires a non-empty target_workspace_id`, entryPath);
          continue;
        }

        const rawTargetPath = getNested(root, ["connections", entryKey, "target_workspace_path"]);
        let targetWorkspacePath: string | undefined;
        if (rawTargetPath !== undefined) {
          targetWorkspacePath = nonEmptyString(rawTargetPath);
          if (targetWorkspacePath === undefined) {
            error(
              `"${entryPath}.target_workspace_path" must be a non-empty string when present`,
              `${entryPath}.target_workspace_path`,
            );
          }
        }

        const rawTargetName = getNested(root, ["connections", entryKey, "target_workspace_name"]);
        let targetWorkspaceName: string | undefined;
        if (rawTargetName !== undefined) {
          targetWorkspaceName = nonEmptyString(rawTargetName);
          if (targetWorkspaceName === undefined) {
            error(
              `"${entryPath}.target_workspace_name" must be a non-empty string when present`,
              `${entryPath}.target_workspace_name`,
            );
          }
        }

        const rawActiveReads = getNested(root, ["connections", entryKey, "active_reads_peer"]);
        let activeReadsPeer = false;
        if (rawActiveReads !== undefined) {
          if (typeof rawActiveReads === "boolean") {
            activeReadsPeer = rawActiveReads;
          } else {
            error(
              `"${entryPath}.active_reads_peer" must be a boolean`,
              `${entryPath}.active_reads_peer`,
            );
          }
        }

        const rawPeerReads = getNested(root, ["connections", entryKey, "peer_reads_active"]);
        let peerReadsActive = false;
        if (rawPeerReads !== undefined) {
          if (typeof rawPeerReads === "boolean") {
            peerReadsActive = rawPeerReads;
          } else {
            error(
              `"${entryPath}.peer_reads_active" must be a boolean`,
              `${entryPath}.peer_reads_active`,
            );
          }
        }

        parsedEdges.push({
          targetWorkspaceId,
          ...(targetWorkspacePath !== undefined ? { targetWorkspacePath } : {}),
          ...(targetWorkspaceName !== undefined ? { targetWorkspaceName } : {}),
          activeReadsPeer,
          peerReadsActive,
        });
      }
      if (parsedEdges.length > 0) {
        connections = parsedEdges.sort((left, right) =>
          left.targetWorkspaceId < right.targetWorkspaceId
            ? -1
            : left.targetWorkspaceId > right.targetWorkspaceId
              ? 1
              : 0,
        );
      }
    }
  }

  if (schemaErrors.length > 0) {
    diagnostics.push(...schemaErrors);
    return { manifest: null, diagnostics };
  }

  if (
    schemaVersion === undefined ||
    workspaceId === undefined ||
    workspaceName === undefined ||
    derivedIndex === undefined ||
    stagingStore === undefined ||
    telemetryStore === undefined ||
    packs === undefined ||
    frontierPosture === undefined ||
    economyPosture === undefined
  ) {
    // Unreachable when `schemaErrors` is empty; keeps the compiler honest without `any`.
    return { manifest: null, diagnostics };
  }

  const manifest: WorkspaceManifest = {
    schemaVersion,
    workspace: {
      id: workspaceId,
      name: workspaceName,
      role,
      ...(boundaryMode !== undefined ? { boundaryMode } : {}),
      ...(siloId !== undefined ? { siloId } : {}),
      ...(collectionId !== undefined ? { collectionId } : {}),
      ...(inheritsFrom !== undefined ? { inheritsFrom } : {}),
      ...(peers !== undefined ? { peers } : {}),
      nodesDir,
    },
    storage: {
      canonicalRef,
      derivedIndex,
      stagingStore,
      telemetryStore,
      // Only non-default policies are materialized, keeping pre-`D015` manifests byte-stable while
      // the default stays readable through `DEFAULT_RATIFICATION_COMMIT_MODE`.
      ...(ratificationCommitMode === DEFAULT_RATIFICATION_COMMIT_MODE
        ? {}
        : { ratificationCommitMode }),
      ...(storageMode !== undefined ? { mode: storageMode } : {}),
      ...(inRepoHistoryMode !== undefined ? { inRepoHistoryMode } : {}),
      ...(managedVaultPath !== undefined ? { managedVaultPath } : {}),
      ...(pendingGitInitChoice !== undefined ? { pendingGitInitChoice } : {}),
      ...(backup !== undefined ? { backup } : {}),
    },
    ontology: {
      packs,
    },
    ...(planning !== undefined ? { planning } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(connections !== undefined ? { connections } : {}),
    modelTiers: {
      frontier: { posture: frontierPosture },
      economy: { posture: economyPosture },
    },
  };

  return { manifest, diagnostics };
}

/* -------------------------------------------------------------------------------------------- */
/* Deterministic manifest serializer (`D012`, `WOS-80`)                                          */
/* -------------------------------------------------------------------------------------------- */

/**
 * Plain (unquoted) YAML scalar shape. Deliberately narrow: anything with leading/trailing
 * whitespace, `#`, quotes, control characters, or a reserved/`number`-looking value is
 * emitted double-quoted so `parseWorkspaceManifest` reads back the exact same string.
 */
const PLAIN_SCALAR_PATTERN = /^[A-Za-z0-9_./][A-Za-z0-9_./:@+-]*$/;
const NUMBER_LIKE_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const RESERVED_PLAIN_SCALARS: ReadonlySet<string> = new Set(["true", "false", "null", "~"]);

function escapeDoubleQuoted(value: string): string {
  let escaped = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (character === "\\") {
      escaped += "\\\\";
    } else if (character === '"') {
      escaped += '\\"';
    } else if (character === "\n") {
      escaped += "\\n";
    } else if (character === "\r") {
      escaped += "\\r";
    } else if (character === "\t") {
      escaped += "\\t";
    } else if (codePoint < 0x20 || codePoint === 0x7f) {
      escaped += `\\u${codePoint.toString(16).padStart(4, "0")}`;
    } else {
      escaped += character;
    }
  }
  return escaped;
}

/** Renders one YAML scalar deterministically (plain when safe, else double-quoted). */
function formatScalar(value: string): string {
  if (
    PLAIN_SCALAR_PATTERN.test(value) &&
    !RESERVED_PLAIN_SCALARS.has(value) &&
    !NUMBER_LIKE_PATTERN.test(value)
  ) {
    return value;
  }
  return `"${escapeDoubleQuoted(value)}"`;
}

/**
 * Deterministic, human-readable `.wikiwiz/config.yaml` serializer (`D012`, `WOS-80`).
 *
 * Emits keys in the canonical manifest order, quoting only scalars that a YAML reader
 * could otherwise mistype. The output round-trips identically through
 * `parseWorkspaceManifest(...)`: `parseWorkspaceManifest(serializeWorkspaceManifest(m))`
 * yields a deep-equal manifest with zero diagnostics, and re-serializing it is
 * byte-identical.
 */
export function serializeWorkspaceManifest(manifest: WorkspaceManifest): string {
  const { workspace } = manifest;
  const lines: string[] = [];
  const push = (depth: number, text: string): void => {
    lines.push(`${"  ".repeat(depth)}${text}`);
  };

  push(0, `schema_version: ${formatScalar(manifest.schemaVersion)}`);
  push(0, "workspace:");
  push(1, `id: ${formatScalar(workspace.id)}`);
  push(1, `name: ${formatScalar(workspace.name)}`);
  push(1, `role: ${formatScalar(workspace.role)}`);
  if (workspace.boundaryMode !== undefined) {
    push(1, `boundary_mode: ${formatScalar(workspace.boundaryMode)}`);
  }
  if (workspace.siloId !== undefined) {
    push(1, `silo_id: ${formatScalar(workspace.siloId)}`);
  }
  if (workspace.collectionId !== undefined) {
    push(1, `collection_id: ${formatScalar(workspace.collectionId)}`);
  }
  if (workspace.inheritsFrom !== undefined) {
    push(1, `inherits_from: ${formatScalar(workspace.inheritsFrom)}`);
  }
  const peers = workspace.peers ?? [];
  if (peers.length > 0) {
    push(1, "peers:");
    for (const peer of peers) {
      push(2, `- ${formatScalar(peer)}`);
    }
  }
  push(1, `nodes_dir: ${formatScalar(workspace.nodesDir)}`);

  push(0, "storage:");
  push(1, `canonical_ref: ${formatScalar(manifest.storage.canonicalRef)}`);
  push(1, `derived_index: ${formatScalar(manifest.storage.derivedIndex)}`);
  push(1, `staging_store: ${formatScalar(manifest.storage.stagingStore)}`);
  push(1, `telemetry_store: ${formatScalar(manifest.storage.telemetryStore)}`);
  if (
    manifest.storage.ratificationCommitMode !== undefined &&
    manifest.storage.ratificationCommitMode !== DEFAULT_RATIFICATION_COMMIT_MODE
  ) {
    push(
      1,
      `ratification_commit_mode: ${formatScalar(manifest.storage.ratificationCommitMode)}`,
    );
  }
  if (manifest.storage.mode !== undefined) {
    push(1, `mode: ${formatScalar(manifest.storage.mode)}`);
  }
  if (manifest.storage.inRepoHistoryMode !== undefined) {
    push(1, `in_repo_history_mode: ${formatScalar(manifest.storage.inRepoHistoryMode)}`);
  }
  if (manifest.storage.managedVaultPath !== undefined) {
    push(1, `managed_vault_path: ${formatScalar(manifest.storage.managedVaultPath)}`);
  }
  if (manifest.storage.pendingGitInitChoice !== undefined) {
    push(1, `pending_git_init_choice: ${manifest.storage.pendingGitInitChoice ? "true" : "false"}`);
  }
  if (manifest.storage.backup !== undefined) {
    const { backup } = manifest.storage;
    push(1, "backup:");
    push(2, `enabled: ${backup.enabled ? "true" : "false"}`);
    push(2, `scope: ${formatScalar(backup.scope)}`);
    if (backup.remoteUrl !== undefined) {
      push(2, `remote_url: ${formatScalar(backup.remoteUrl)}`);
    }
    if (backup.branch !== undefined) {
      push(2, `branch: ${formatScalar(backup.branch)}`);
    }
    if (backup.vaultSlug !== undefined) {
      push(2, `vault_slug: ${formatScalar(backup.vaultSlug)}`);
    }
  }

  push(0, "ontology:");
  push(1, "packs:");
  for (const pack of manifest.ontology.packs) {
    push(2, `- ${formatScalar(pack)}`);
  }

  if (manifest.planning !== undefined) {
    const { planning } = manifest;
    push(0, "planning:");
    push(1, `mode: ${formatScalar(planning.mode)}`);
    if (planning.preset !== undefined) {
      push(1, `preset: ${formatScalar(planning.preset)}`);
    }
    if (planning.trackerLabel !== undefined) {
      push(1, `tracker_label: ${formatScalar(planning.trackerLabel)}`);
    }
    const uriSchemes = planning.uriSchemes ?? [];
    if (uriSchemes.length > 0) {
      push(1, "uri_schemes:");
      for (const scheme of uriSchemes) {
        push(2, `- ${formatScalar(scheme)}`);
      }
    }
    const issueKeyPrefixes = planning.issueKeyPrefixes ?? [];
    if (issueKeyPrefixes.length > 0) {
      push(1, "issue_key_prefixes:");
      for (const prefix of issueKeyPrefixes) {
        push(2, `- ${formatScalar(prefix)}`);
      }
    }
    if (planning.teamKey !== undefined) {
      push(1, `team_key: ${formatScalar(planning.teamKey)}`);
    }
    const mcpCreateTools = planning.mcpCreateTools ?? [];
    if (mcpCreateTools.length > 0) {
      push(1, "mcp_create_tools:");
      for (const tool of mcpCreateTools) {
        push(2, `- ${formatScalar(tool)}`);
      }
    }
    if (planning.adapter !== undefined) {
      push(1, `adapter: ${formatScalar(planning.adapter)}`);
    }
  }

  if (manifest.approvals !== undefined) {
    const { approvals } = manifest;
    push(0, "approvals:");
    push(1, `preset: ${formatScalar(approvals.preset)}`);
    const overrideEntries = APPROVAL_CATEGORIES.flatMap((category) => {
      const action = approvals.categoryOverrides?.[category];
      return action !== undefined ? [[category, action] as const] : [];
    });
    if (overrideEntries.length > 0) {
      push(1, "category_overrides:");
      for (const [category, action] of overrideEntries) {
        push(2, `${category}: ${formatScalar(action)}`);
      }
    }
  }

  if (manifest.connections !== undefined && manifest.connections.length > 0) {
    const sortedEdges = [...manifest.connections].sort((left, right) =>
      left.targetWorkspaceId < right.targetWorkspaceId
        ? -1
        : left.targetWorkspaceId > right.targetWorkspaceId
          ? 1
          : 0,
    );
    const usedKeys = new Set<string>();
    push(0, "connections:");
    sortedEdges.forEach((edge, idx) => {
      const safeCandidate = /^[A-Za-z0-9_.-]+$/.test(edge.targetWorkspaceId)
        ? edge.targetWorkspaceId
        : `edge_${idx}`;
      let yamlKey = safeCandidate;
      let counter = 1;
      while (usedKeys.has(yamlKey)) {
        yamlKey = `${safeCandidate}_${counter}`;
        counter += 1;
      }
      usedKeys.add(yamlKey);
      push(1, `${yamlKey}:`);
      push(2, `target_workspace_id: ${formatScalar(edge.targetWorkspaceId)}`);
      if (edge.targetWorkspacePath !== undefined) {
        push(2, `target_workspace_path: ${formatScalar(edge.targetWorkspacePath)}`);
      }
      if (edge.targetWorkspaceName !== undefined) {
        push(2, `target_workspace_name: ${formatScalar(edge.targetWorkspaceName)}`);
      }
      push(2, `active_reads_peer: ${edge.activeReadsPeer ? "true" : "false"}`);
      push(2, `peer_reads_active: ${edge.peerReadsActive ? "true" : "false"}`);
    });
  }

  push(0, "model_tiers:");
  push(1, "frontier:");
  push(2, `posture: ${formatScalar(manifest.modelTiers.frontier.posture)}`);
  push(1, "economy:");
  push(2, `posture: ${formatScalar(manifest.modelTiers.economy.posture)}`);

  return `${lines.join("\n")}\n`;
}
