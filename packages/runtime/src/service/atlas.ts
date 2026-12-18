/**
 * `atlas.saveNode` Host handler (`WOS-5`, `src/host/service/atlas.ts`).
 *
 * Implements `D003` governed authoring: autonomous-zone candidates are written directly into
 * the working tree, while anything touching the Human-Ratified Zone is staged as a Context Diff
 * in `.wikiwiz/staging.sqlite`.
 *
 * Routing rules (all enforced through the Lead-owned seam in `../write.ts`):
 * 1. `mode: "stage-proposal"` always stages.
 * 2. Otherwise `effectiveSaveMode` upgrades to staging whenever either the candidate or the
 *    existing target belongs to the `human-ratified` zone (`active-truth` /
 *    `ratified-decision` / `vision` / `strategic-bet` / `decision` / `principle` / `non-goal` /
 *    `spec`).
 * 3. Patching a node inherited from a federated parent vault always stages: the child vault can
 *    only ratify a local override, never silently mutate parent truth.
 *
 * Direct writes never commit: the runtime re-reads the working tree and rebuilds
 * `.wikiwiz/index.sqlite` so the returned node and the derived index can never disagree with
 * the Markdown a human just saved (`D003` "or Git Commit" remains the explicit Git action).
 */

import {
  getGovernanceZone,
  isEpistemicStatus,
  isNodeType,
  isScopeSelector,
  PROVENANCE_REF_KINDS,
  parseWikiNode,
  resolveNodeOriginKind,
} from "@wikiwiz/core";
import type {
  GovernanceZone,
  NodeDiagnostic,
  ProposalSubmission,
  ProvenanceRef,
  ProvenanceRefKind,
  ScopeSelector,
  VaultSnapshot,
  WikiNode,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type {
  AtlasSaveMode,
  AtlasSaveNodeParams,
  AtlasSaveNodeResult,
} from "../contracts.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { conflict, governanceViolation, internalError, validationError } from "../errors.js";
import {
  assertBaseContentMatches,
  assertCreateTargetIsFree,
  assertTargetNodeExists,
  classifyMutationGovernance,
  effectiveSaveMode,
  isNodePathForId,
  readVaultMarkdown,
  resolveVaultWriteTarget,
} from "../write.js";
import { recordVaultWriteAndQueueBackgroundSync } from "./recent-changes.js";
import type { RecentChangesServiceOptions } from "./recent-changes.js";
import type { MutationGovernance, VaultWriteTarget } from "../write.js";

/** `VaultSnapshot.sourceRef`/node provenance value for live working-tree reads. */
const WORKTREE_SOURCE_REF = "worktree";

/** Producer id recorded on staged Atlas edits when the caller supplies no `author`. */
const DEFAULT_ATLAS_PRODUCER_ID = "wikiweb-atlas";

const ATLAS_SAVE_MODES: readonly AtlasSaveMode[] = ["auto-governed", "stage-proposal"];
const PROVENANCE_REF_KIND_SET: ReadonlySet<string> = new Set(PROVENANCE_REF_KINDS);

type AtlasOperation = NonNullable<AtlasSaveNodeParams["operation"]>;

const ATLAS_OPERATIONS: readonly AtlasOperation[] = [
  "create-node",
  "patch-node",
  "supersede-node",
];

/* -------------------------------------------------------------------------------------------- */
/* Shared candidate validation helpers (also consumed by `./proposals.ts`)                        */
/* -------------------------------------------------------------------------------------------- */

/** Trims a required string field, throwing `VALIDATION_ERROR` when it is missing/blank. */
function requireNonEmptyText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

/** Validates a `baseContentSha256` value as a canonical lowercase SHA-256 hex digest. */
export function validateContentSha256(
  value: string | undefined,
  field = "baseContentSha256",
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw validationError(`${field} must be a 64-character lowercase hex SHA-256 digest.`, {
      [field]: value,
    });
  }
  return value;
}

/** Validates `ScopeSelector` strings and returns a fresh, order-preserving array. */
export function validateScopeSelectors(
  scopes: readonly ScopeSelector[] | undefined,
): readonly ScopeSelector[] {
  if (scopes === undefined) {
    return [];
  }
  if (!Array.isArray(scopes)) {
    throw validationError("scopes must be an array of `<namespace>:<pattern>` selectors.");
  }
  return scopes.map((scope, index) => {
    if (typeof scope !== "string" || !isScopeSelector(scope)) {
      throw validationError(
        `scopes[${index}] is not a valid <namespace>:<pattern> scope selector: ${String(scope)}`,
      );
    }
    return scope;
  });
}

/** Validates `ProvenanceRef` values (URI + locked kind + optional string excerpt). */
export function validateProvenanceRefs(
  refs: readonly ProvenanceRef[] | undefined,
): readonly ProvenanceRef[] {
  if (refs === undefined) {
    return [];
  }
  if (!Array.isArray(refs)) {
    throw validationError("provenanceRefs must be an array of provenance references.");
  }
  return refs.map((ref, index) => {
    if (typeof ref !== "object" || ref === null) {
      throw validationError(`provenanceRefs[${index}] must be an object.`);
    }
    const uri = requireNonEmptyText(ref.uri, `provenanceRefs[${index}].uri`);
    const kind = ref.kind;
    if (typeof kind !== "string" || !PROVENANCE_REF_KIND_SET.has(kind)) {
      throw validationError(
        `provenanceRefs[${index}].kind is not a locked provenance-ref kind: ${String(kind)}`,
      );
    }
    if (ref.excerpt !== undefined && typeof ref.excerpt !== "string") {
      throw validationError(`provenanceRefs[${index}].excerpt must be a string when provided.`);
    }
    return {
      uri,
      kind: kind as ProvenanceRefKind,
      ...(ref.excerpt !== undefined ? { excerpt: ref.excerpt } : {}),
    };
  });
}

/** Finds the snapshot node with `nodeId` (local nodes shadow inherited ones in the snapshot). */
export function findSnapshotNode(snapshot: VaultSnapshot, nodeId: string): WikiNode | null {
  for (const node of snapshot.nodes) {
    if (node.id === nodeId) {
      return node;
    }
  }
  return null;
}

/** Finds the snapshot node at an exact vault-root-relative POSIX path. */
export function findSnapshotNodeByPath(
  snapshot: VaultSnapshot,
  relativePath: string,
): WikiNode | null {
  for (const node of snapshot.nodes) {
    if (node.provenance.relativePath === relativePath) {
      return node;
    }
  }
  return null;
}

/** Finds the local (non-inherited) node that a committed Markdown write just produced. */
export function findAppliedLocalNode(
  snapshot: VaultSnapshot,
  relativePath: string,
  nodeId: string,
): WikiNode | null {
  for (const node of snapshot.nodes) {
    if (node.provenance.relativePath === relativePath && node.id === nodeId) {
      return node;
    }
  }
  return null;
}

/** Formats parser diagnostics into an RPC-error-safe details payload. */
function diagnosticDetails(diagnostics: readonly NodeDiagnostic[]): readonly object[] {
  return diagnostics.map((diagnostic) => ({
    code: diagnostic.code,
    message: diagnostic.message,
    ...(diagnostic.relativePath !== undefined
      ? { relativePath: diagnostic.relativePath }
      : {}),
    ...(diagnostic.line !== undefined ? { line: diagnostic.line } : {}),
  }));
}

/**
 * Parses candidate Markdown as a canonical WikiWiz node, refusing anything the vault reader
 * would reject (missing/invalid frontmatter, invalid scopes, malformed links, ...).
 */
export function parseCandidateNodeMarkdown(
  rawMarkdown: string,
  target: VaultWriteTarget,
  manifest: WorkspaceManifest,
): WikiNode {
  if (typeof rawMarkdown !== "string" || rawMarkdown.trim().length === 0) {
    throw validationError("rawMarkdown must be a non-empty Markdown document.");
  }
  const parsed = parseWikiNode({
    rawMarkdown,
    relativePath: target.relativePath,
    workspaceId: manifest.workspace.id,
    vaultRole: manifest.workspace.role,
    inherited: false,
    sourceRef: WORKTREE_SOURCE_REF,
    commitSha: null,
    blobSha: null,
  });
  const errors = parsed.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (parsed.node === null || errors.length > 0) {
    throw validationError(
      "Candidate Markdown is not a valid WikiWiz node; fix the reported frontmatter diagnostics.",
      {
        targetRelativePath: target.relativePath,
        diagnostics: diagnosticDetails(errors),
      },
    );
  }
  return parsed.node;
}

/* -------------------------------------------------------------------------------------------- */
/* `atlas.saveNode`                                                                              */
/* -------------------------------------------------------------------------------------------- */

/** Validates the operation discriminator, when supplied. */
function resolveRequestedOperation(
  operation: AtlasSaveNodeParams["operation"],
): AtlasOperation | undefined {
  if (operation === undefined) {
    return undefined;
  }
  if (!ATLAS_OPERATIONS.includes(operation)) {
    throw validationError(
      `operation is not supported: ${String(operation)} (expected one of ${ATLAS_OPERATIONS.join(", ")})`,
      { operation },
    );
  }
  return operation;
}

/** Refuses a patch/supersede whose Markdown path differs from the existing node's file. */
function assertTargetPathMatchesExisting(
  existing: WikiNode,
  target: VaultWriteTarget,
  operation: AtlasOperation,
): void {
  if (
    !existing.provenance.inherited &&
    existing.provenance.relativePath !== target.relativePath
  ) {
    throw conflict(
      `\`${operation}\` must write the existing node's own file; use \`create-node\` for a new path.`,
      {
        nodeId: existing.id,
        existingRelativePath: existing.provenance.relativePath,
        targetRelativePath: target.relativePath,
      },
    );
  }
}

/**
 * Enforces create/patch/supersede target invariants before any governance routing, so a staged
 * proposal can never encode an un-applyable operation.
 */
function assertOperationTargets(
  operation: AtlasOperation,
  nodeId: string,
  supersedesNodeId: string | undefined,
  existingById: WikiNode | null,
  existingByPath: WikiNode | null,
  target: VaultWriteTarget,
): void {
  if (existingByPath !== null && existingByPath.id !== nodeId) {
    throw conflict(
      `Target path "${target.relativePath}" is already occupied by node "${existingByPath.id}".`,
      { nodeId, occupiedBy: existingByPath.id, targetRelativePath: target.relativePath },
    );
  }
  switch (operation) {
    case "create-node":
      assertCreateTargetIsFree(existingByPath, existingById);
      return;
    case "patch-node": {
      const existing = assertTargetNodeExists(existingById, nodeId);
      assertTargetPathMatchesExisting(existing, target, operation);
      return;
    }
    case "supersede-node": {
      if (supersedesNodeId !== undefined && supersedesNodeId === nodeId) {
        throw validationError("supersedesNodeId must differ from nodeId.", { nodeId });
      }
      if (existingById === null) {
        // Superseding with a brand-new replacement node: the target file must be free.
        assertCreateTargetIsFree(existingByPath, null);
        return;
      }
      assertTargetPathMatchesExisting(existingById, target, operation);
      return;
    }
  }
}

/**
 * The zone that forced a candidate into the Ratification Inbox: a human-ratified candidate,
 * existing target, or superseded target wins; otherwise the existing zone (or candidate zone).
 */
function stagedGovernanceZone(
  governance: MutationGovernance,
  supersededZone: GovernanceZone | null,
): GovernanceZone {
  if (
    governance.candidateZone === "human-ratified" ||
    governance.existingZone === "human-ratified" ||
    supersededZone === "human-ratified"
  ) {
    return "human-ratified";
  }
  return governance.existingZone ?? governance.candidateZone;
}

/** Builds the `ProposalSubmission` staged for a governed `atlas.saveNode`. */
function buildAtlasProposalSubmission(
  params: AtlasSaveNodeParams,
  operation: AtlasOperation,
  target: VaultWriteTarget,
  candidate: WikiNode,
  existing: WikiNode | null,
  author: string,
  scopes: readonly ScopeSelector[],
  provenanceRefs: readonly ProvenanceRef[],
): ProposalSubmission {
  const baseContentSha256 =
    params.baseContentSha256 ?? (operation === "create-node" ? undefined : existing?.provenance.contentSha256);
  const trimmedSupersedes = params.supersedesNodeId?.trim();
  const defaultRationale =
    operation === "create-node"
      ? `Atlas creation of "${candidate.id}" requires human ratification.`
      : `Atlas ${operation} of "${candidate.id}" requires human ratification.`;
  return {
    operation,
    targetNodeId: candidate.id,
    ...(trimmedSupersedes !== undefined && trimmedSupersedes.length > 0
      ? { supersedesNodeId: trimmedSupersedes }
      : {}),
    candidateNodeType: candidate.type,
    candidateEpistemicStatus: candidate.status,
    targetRelativePath: target.relativePath,
    ...(baseContentSha256 !== undefined ? { baseContentSha256 } : {}),
    proposedMarkdown: params.rawMarkdown,
    rationale: params.rationale?.trim() ?? defaultRationale,
    producerId: author,
    modelTier: "human",
    ...(scopes.length > 0 ? { scopes } : {}),
    provenanceRefs,
  };
}

export function saveAtlasNode(
  runtime: WorkspaceRuntime,
  params: AtlasSaveNodeParams,
  signal?: AbortSignal,
  options?: RecentChangesServiceOptions,
): AtlasSaveNodeResult {
  assertNotAborted(signal);

  if (!ATLAS_SAVE_MODES.includes(params.mode)) {
    throw validationError(
      `mode is not supported: ${String(params.mode)} (expected one of ${ATLAS_SAVE_MODES.join(", ")})`,
      { mode: params.mode },
    );
  }
  const mode: AtlasSaveMode = params.mode;
  const nodeId = requireNonEmptyText(params.nodeId, "nodeId");
  if (!isNodeType(params.candidateNodeType)) {
    throw validationError(
      `candidateNodeType is not a canonical node type: ${String(params.candidateNodeType)}`,
    );
  }
  if (!isEpistemicStatus(params.candidateEpistemicStatus)) {
    throw validationError(
      `candidateEpistemicStatus is not a canonical epistemic status: ${String(params.candidateEpistemicStatus)}`,
    );
  }
  if (typeof params.rawMarkdown !== "string" || params.rawMarkdown.trim().length === 0) {
    throw validationError("rawMarkdown must be a non-empty Markdown document.");
  }
  const scopes = validateScopeSelectors(params.scopes);
  const provenanceRefs = validateProvenanceRefs(params.provenanceRefs);
  const requestedOperation = resolveRequestedOperation(params.operation);
  if (params.supersedesNodeId !== undefined && typeof params.supersedesNodeId !== "string") {
    throw validationError("supersedesNodeId must be a non-empty string when provided.");
  }
  const supersedesNodeId = params.supersedesNodeId?.trim();
  if (params.supersedesNodeId !== undefined && (supersedesNodeId ?? "").length === 0) {
    throw validationError("supersedesNodeId must be a non-empty string when provided.");
  }
  const baseContentSha256 = validateContentSha256(params.baseContentSha256);
  if (params.author !== undefined && typeof params.author !== "string") {
    throw validationError("author must be a string when provided.");
  }
  const author = params.author?.trim() ?? "";
  const producerId = author.length > 0 ? author : DEFAULT_ATLAS_PRODUCER_ID;

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);

  const target = resolveVaultWriteTarget(
    runtime.workspacePath,
    prepared.snapshot.manifest,
    params.targetRelativePath,
  );
  if (!isNodePathForId(target.relativePath, nodeId)) {
    throw validationError(
      `targetRelativePath must point at "<nodeId>.md" for nodeId "${nodeId}".`,
      { targetRelativePath: target.relativePath, nodeId },
    );
  }
  const candidate = parseCandidateNodeMarkdown(
    params.rawMarkdown,
    target,
    prepared.snapshot.manifest,
  );
  if (candidate.id !== nodeId) {
    throw validationError(
      `Candidate Markdown declares id "${candidate.id}" but nodeId is "${nodeId}".`,
      { nodeId, candidateNodeId: candidate.id },
    );
  }
  if (candidate.type !== params.candidateNodeType) {
    throw validationError(
      `Candidate Markdown declares type "${candidate.type}" but candidateNodeType is "${params.candidateNodeType}".`,
      { nodeId, markdownType: candidate.type, candidateNodeType: params.candidateNodeType },
    );
  }
  if (candidate.status !== params.candidateEpistemicStatus) {
    throw validationError(
      `Candidate Markdown declares status "${candidate.status}" but candidateEpistemicStatus is "${params.candidateEpistemicStatus}".`,
      {
        nodeId,
        markdownStatus: candidate.status,
        candidateEpistemicStatus: params.candidateEpistemicStatus,
      },
    );
  }

  const existingById = findSnapshotNode(prepared.snapshot, nodeId);
  const existingByPath = findSnapshotNodeByPath(prepared.snapshot, target.relativePath);
  const operation: AtlasOperation =
    requestedOperation ?? (existingById !== null ? "patch-node" : "create-node");
  assertOperationTargets(operation, nodeId, supersedesNodeId, existingById, existingByPath, target);

  // `D012` write provenance guard (`WOS-83`): a node owned by an upstream vault — an inherited
  // `org-root` parent or an opted-in sibling peer — is read-only in this workspace. A direct save
  // would silently overwrite another vault's `active-truth`, so it is refused with the upstream
  // vault named. Staging a Context Diff stays available (`D003`: the child ratifies an override, it
  // never mutates parent truth).
  const existingOriginKind =
    existingById === null ? "local" : resolveNodeOriginKind(existingById.provenance);
  if (existingById !== null && existingOriginKind !== "local" && mode === "auto-governed") {
    const upstreamId =
      existingById.provenance.originWorkspaceId ?? existingById.provenance.workspaceId;
    const upstreamName = existingById.provenance.originWorkspaceName ?? upstreamId;
    throw governanceViolation(
      `atlas.saveNode cannot overwrite node "${nodeId}": it belongs to upstream vault "${upstreamName}" (${upstreamId}) as ${existingOriginKind}, which is read-only here. ` +
        'Stage the change as a Context Diff with mode: "stage-proposal" instead.',
      {
        nodeId,
        originKind: existingOriginKind,
        originWorkspaceId: upstreamId,
        originWorkspaceName: upstreamName,
        upstreamPath: existingById.provenance.relativePath,
      },
    );
  }

  // CAS is validated up front in both modes so a stale editor session is told immediately;
  // staged proposals also record the base hash so `proposals.review` re-checks it later.
  if (baseContentSha256 !== undefined) {
    assertBaseContentMatches(existingById, baseContentSha256);
  }

  const governance = classifyMutationGovernance(candidate.type, candidate.status, existingById);
  const inheritedTarget = existingById?.provenance.inherited === true;
  // `D003` §2 requires sign-off for *superseding* a human-ratified node, even when the replacement
  // candidate is itself autonomous-zone.
  const supersededNode =
    operation === "supersede-node" && supersedesNodeId !== undefined
      ? findSnapshotNode(prepared.snapshot, supersedesNodeId)
      : null;
  const supersededZone =
    supersededNode === null
      ? null
      : getGovernanceZone(supersededNode.type, supersededNode.status);
  // `D019` §1: direct human WYSIWYG edits on local docs (including local ratified docs) save
  // directly with a `recent_changes` receipt; read-only inherited/peer docs (`D012`),
  // superseding a human-ratified node (`D019` §2 hard floor), and explicit `stage-proposal`
  // requests continue staging proposals.
  const effectiveMode: AtlasSaveMode =
    mode === "stage-proposal" || inheritedTarget || supersededZone === "human-ratified"
      ? "stage-proposal"
      : "auto-governed";

  assertNotAborted(signal);

  if (effectiveMode === "stage-proposal") {
    const submission = buildAtlasProposalSubmission(
      { ...params, baseContentSha256 },
      operation,
      target,
      candidate,
      existingById,
      producerId,
      scopes,
      provenanceRefs,
    );
    const proposal = prepared.stagingStore.submitProposal(submission);
    return {
      outcome: "staged-proposal",
      governanceZone: stagedGovernanceZone(governance, supersededZone),
      proposal,
    };
  }

  recordVaultWriteAndQueueBackgroundSync({
    workspacePath: runtime.workspacePath,
    markdown: params.rawMarkdown,
    receipt: {
      nodeId,
      targetRelativePath: target.relativePath,
      tier: "auto-saved",
      category: null,
      summary: `Edited "${candidate.title}" in Atlas`,
      gitCommitSha: null,
      origin: "your-edit",
      nodeTitle: candidate.title,
      userDirectedQuote: null,
      transcriptVerified: null,
      proposalId: null,
    },
    ...(options !== undefined || author.length > 0
      ? {
          options: {
            ...(options ?? {}),
            ...(author.length > 0 ? { author: { name: author, email: `${author}@wikiwiz.local` } } : {}),
          },
        }
      : {}),
  });
  if (readVaultMarkdown(target) !== params.rawMarkdown) {
    throw internalError("Vault write verification failed: read-back Markdown differs from the candidate.", {
      targetRelativePath: target.relativePath,
    });
  }
  const after = runtime.prepare(signal);
  const applied = findAppliedLocalNode(after.snapshot, target.relativePath, nodeId);
  if (applied === null) {
    throw internalError(
      "The written Markdown did not materialize as a canonical node; the vault index is inconsistent.",
      { nodeId, targetRelativePath: target.relativePath },
    );
  }
  return {
    outcome: "saved-direct",
    governanceZone: "autonomous-agent",
    node: applied,
    indexSummary: after.indexSummary,
  };
}
