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
  RecentChangesStore,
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
  computeEditDistanceChars,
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
/* Contract A & B: Automatic `supersede-node` flip & 1-hop downstream staleness cascade         */
/* -------------------------------------------------------------------------------------------- */

const GOVERNANCE_LINK_VERBS = [
  "constrains",
  "supersedes",
  "contradicts",
  "derives-from",
  "addresses",
] as const;

const DOWNSTREAM_STALENESS_TYPES: ReadonlySet<string> = new Set([
  "spec",
  "architecture",
  "playbook",
]);

const RETIRABLE_EXPLORATORY_TYPES: ReadonlySet<string> = new Set(["note", "evidence"]);

function compareUtf16(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedUniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareUtf16);
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalizeJson(entry)).join(",")}]`;
  }
  const record = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record).sort(compareUtf16);
  const pairs = keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${pairs.join(",")}}`;
}

function extractNormalizedHeadings(body: string): readonly string[] {
  const headings: string[] = [];
  for (const line of body.replace(/\r\n/gu, "\n").split("\n")) {
    const match = /^#{1,6}\s+(.+)$/u.exec(line);
    if (match !== null) {
      headings.push(match[1]!.trim().replace(/\s+/gu, " ").toLowerCase());
    }
  }
  return headings;
}

function normalizeProseBody(body: string): string {
  return body
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function countChangedNonEmptyLines(beforeBody: string, afterBody: string): number {
  const beforeLines = beforeBody.length === 0 ? [] : beforeBody.split("\n");
  const afterLines = afterBody.length === 0 ? [] : afterBody.split("\n");
  let start = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (start < minLen && beforeLines[start] === afterLines[start]) {
    start += 1;
  }
  let endBefore = beforeLines.length;
  let endAfter = afterLines.length;
  while (
    endBefore > start &&
    endAfter > start &&
    beforeLines[endBefore - 1] === afterLines[endAfter - 1]
  ) {
    endBefore -= 1;
    endAfter -= 1;
  }
  const remainingBefore = beforeLines
    .slice(start, endBefore)
    .filter((line) => line.trim().length > 0).length;
  const remainingAfter = afterLines
    .slice(start, endAfter)
    .filter((line) => line.trim().length > 0).length;
  return Math.max(remainingBefore, remainingAfter);
}

function trimCommonChars(left: string, right: string): readonly [string, string] {
  let start = 0;
  const minLen = Math.min(left.length, right.length);
  while (start < minLen && left.charCodeAt(start) === right.charCodeAt(start)) {
    start += 1;
  }
  let endLeft = left.length;
  let endRight = right.length;
  while (
    endLeft > start &&
    endRight > start &&
    left.charCodeAt(endLeft - 1) === right.charCodeAt(endRight - 1)
  ) {
    endLeft -= 1;
    endRight -= 1;
  }
  return [left.slice(start, endLeft), right.slice(start, endRight)];
}

/**
 * Sets or inserts a scalar key inside YAML frontmatter without inventing non-schema fields.
 * Returns `null` when frontmatter is missing or the resulting Markdown is unchanged.
 */
export function setFrontmatterScalar(
  rawMarkdown: string,
  key: string,
  value: string,
): string | null {
  const opening = rawMarkdown.startsWith("---\n")
    ? 4
    : rawMarkdown.startsWith("---\r\n")
      ? 5
      : -1;
  if (opening === -1) {
    return null;
  }
  const closingMatch = /\r?\n---(?:\r?\n|$)/u.exec(rawMarkdown.slice(opening - 1));
  if (closingMatch === null) {
    return null;
  }
  const closeStart = opening - 1 + closingMatch.index;
  const frontmatter = rawMarkdown.slice(0, closeStart);
  const remainder = rawMarkdown.slice(closeStart);
  const linePattern = new RegExp(`^${key}:[^\\r\\n]*$`, "mu");
  const rendered = `${key}: ${value}`;
  let updated: string;
  if (linePattern.test(frontmatter)) {
    updated = `${frontmatter.replace(linePattern, rendered)}${remainder}`;
  } else if (key === "needs_review" && /^status:[^\r\n]*$/mu.test(frontmatter)) {
    updated = `${frontmatter.replace(/^status:[^\r\n]*$/mu, (line) => `${line}\n${rendered}`)}${remainder}`;
  } else {
    const trimmedFrontmatter = frontmatter.replace(/\r?\n$/u, "");
    updated = `${trimmedFrontmatter}\n${rendered}${remainder.startsWith("\n") ? "" : "\n"}${remainder}`;
  }
  return updated === rawMarkdown ? null : updated;
}

/**
 * Deterministic zero-LLM materiality predicate (`WOS-219` Contract B §2).
 * Returns `true` for status/type/invariant/scope/governance-link/heading changes or substantive
 * body prose changes; returns `false` for pure whitespace, single-line typos, or cosmetic edits.
 */
export function isMaterialUpstreamChange(beforeNode: WikiNode, afterNode: WikiNode): boolean {
  if (beforeNode.status !== afterNode.status || beforeNode.type !== afterNode.type) {
    return true;
  }
  if (canonicalizeJson(beforeNode.invariants) !== canonicalizeJson(afterNode.invariants)) {
    return true;
  }
  if (
    canonicalizeJson(sortedUniqueStrings(beforeNode.scopes)) !==
    canonicalizeJson(sortedUniqueStrings(afterNode.scopes))
  ) {
    return true;
  }
  for (const verb of GOVERNANCE_LINK_VERBS) {
    const beforeLinks = sortedUniqueStrings(beforeNode.links[verb] ?? []);
    const afterLinks = sortedUniqueStrings(afterNode.links[verb] ?? []);
    if (canonicalizeJson(beforeLinks) !== canonicalizeJson(afterLinks)) {
      return true;
    }
  }
  if (
    canonicalizeJson(extractNormalizedHeadings(beforeNode.body)) !==
    canonicalizeJson(extractNormalizedHeadings(afterNode.body))
  ) {
    return true;
  }

  const normBefore = normalizeProseBody(beforeNode.body);
  const normAfter = normalizeProseBody(afterNode.body);
  if (normBefore === normAfter) {
    return false;
  }
  if (countChangedNonEmptyLines(normBefore, normAfter) >= 2) {
    return true;
  }
  if (normBefore.length === 0 || Math.abs(normBefore.length - normAfter.length) >= 20) {
    return true;
  }
  const [trimmedBefore, trimmedAfter] = trimCommonChars(normBefore, normAfter);
  if (trimmedBefore.length > 2000 || trimmedAfter.length > 2000) {
    return true;
  }
  const dist = computeEditDistanceChars(trimmedBefore, trimmedAfter);
  return dist >= 20 || dist / Math.max(1, normBefore.length) >= 0.05;
}

function isEligibleUpstream(
  type: WikiNode["type"],
  beforeStatus: WikiNode["status"],
  afterStatus: WikiNode["status"],
): boolean {
  if (type === "decision") {
    return beforeStatus === "ratified-decision" || afterStatus === "ratified-decision";
  }
  if (type === "vision" || type === "principle") {
    return beforeStatus === "active-truth" || afterStatus === "active-truth";
  }
  return false;
}

function isLocalVaultNode(node: WikiNode): boolean {
  return node.provenance.inherited !== true && resolveNodeOriginKind(node.provenance) === "local";
}

function collectSupersedeCandidateIds(input: {
  readonly operation: string;
  readonly replacementNode: WikiNode;
  readonly supersedesNodeId?: string | null | undefined;
}): readonly string[] {
  const { operation, replacementNode, supersedesNodeId } = input;
  if (
    replacementNode.status === "superseded" ||
    replacementNode.status === "archived"
  ) {
    return [];
  }
  const isCanonicalReplacement =
    replacementNode.status === "ratified-decision" ||
    replacementNode.status === "active-truth";
  const hasSupersedesLinks = (replacementNode.links.supersedes?.length ?? 0) > 0;
  if (
    operation !== "supersede-node" &&
    !(isCanonicalReplacement && hasSupersedesLinks)
  ) {
    return [];
  }

  const ids = new Set<string>();
  const trimmedSupersedes = supersedesNodeId?.trim();
  if (
    trimmedSupersedes !== undefined &&
    trimmedSupersedes.length > 0 &&
    (operation === "supersede-node" || isCanonicalReplacement)
  ) {
    ids.add(trimmedSupersedes);
  }
  for (const linkedId of replacementNode.links.supersedes ?? []) {
    const trimmed = linkedId.trim();
    if (trimmed.length > 0) {
      ids.add(trimmed);
    }
  }
  return [...ids].sort(compareUtf16);
}

export interface ApplySupersedeAndCascadeInput {
  readonly runtime: WorkspaceRuntime;
  readonly snapshot: VaultSnapshot;
  readonly operation: string;
  readonly primaryWrittenNode: WikiNode;
  readonly existingPrimaryNode: WikiNode | null;
  readonly supersedesNodeId?: string | null | undefined;
  readonly allowSupersedeFlip: boolean;
  readonly tier: "inbox" | "auto-saved";
  readonly supersedeCategory: "housekeeping" | null;
  readonly supersedeOrigin: "inbox-approved" | "your-edit" | "from-chat" | "auto-saved";
  readonly cascadeOrigin: "inbox-approved" | "auto-saved";
  readonly proposalId: string | null;
  readonly recentChangesStore?: RecentChangesStore | undefined;
  readonly recentChangesOptions?: RecentChangesServiceOptions | undefined;
}

export interface ApplySupersedeAndCascadeResult {
  readonly supersededNodeIds: readonly string[];
  readonly flaggedStaleNodeIds: readonly string[];
  readonly modifiedRelativePaths: readonly string[];
}

/**
 * Applies Contract A (`status: superseded` flip on superseded targets) and Contract B
 * (1-hop deterministic `needs_review: true` staleness cascade on dependent local
 * `spec`/`architecture`/`playbook` nodes) with `D018`/`D019` durable Undo receipts persisted
 * before each Markdown write.
 */
export function applySupersedeAndStalenessCascade(
  input: ApplySupersedeAndCascadeInput,
): ApplySupersedeAndCascadeResult {
  const {
    runtime,
    snapshot,
    operation,
    primaryWrittenNode,
    existingPrimaryNode,
    supersedesNodeId,
    allowSupersedeFlip,
    tier,
    supersedeCategory,
    supersedeOrigin,
    cascadeOrigin,
    proposalId,
    recentChangesStore,
    recentChangesOptions,
  } = input;

  const supersededNodeIds: string[] = [];
  const flaggedStaleNodeIds: string[] = [];
  const modifiedRelativePaths: string[] = [];
  const upstreamEvents: {
    readonly beforeUpstream: WikiNode;
    readonly afterUpstream: WikiNode;
    readonly reason: "superseded" | "changed";
  }[] = [];

  // Contract A: automatic `status: superseded` flip on eligible local targets.
  if (allowSupersedeFlip) {
    const candidateIds = collectSupersedeCandidateIds({
      operation,
      replacementNode: primaryWrittenNode,
      supersedesNodeId,
    });
    for (const oldId of candidateIds) {
      if (oldId === primaryWrittenNode.id) {
        continue;
      }
      const oldNode = findSnapshotNode(snapshot, oldId);
      if (oldNode === null) {
        continue;
      }
      if (!isLocalVaultNode(oldNode)) {
        continue;
      }
      if (oldNode.status === "superseded" || oldNode.status === "archived") {
        continue;
      }
      if (oldNode.status === "exploratory" && RETIRABLE_EXPLORATORY_TYPES.has(oldNode.type)) {
        continue;
      }
      const supersededMarkdown = setFrontmatterScalar(oldNode.rawMarkdown, "status", "superseded");
      if (supersededMarkdown === null) {
        continue;
      }
      const oldTarget = resolveVaultWriteTarget(
        runtime.workspacePath,
        snapshot.manifest,
        oldNode.provenance.relativePath,
      );
      const summary = `Marked "${oldNode.title}" as superseded by "${primaryWrittenNode.title}"`;
      const receipt = recordVaultWriteAndQueueBackgroundSync({
        workspacePath: runtime.workspacePath,
        markdown: supersededMarkdown,
        receipt: {
          nodeId: oldNode.id,
          targetRelativePath: oldTarget.relativePath,
          tier,
          category: supersedeCategory,
          summary,
          gitCommitSha: null,
          origin: supersedeOrigin,
          nodeTitle: oldNode.title,
          userDirectedQuote: null,
          transcriptVerified: null,
          proposalId,
        },
        ...(recentChangesOptions !== undefined ? { options: recentChangesOptions } : {}),
      });
      if (
        recentChangesStore !== undefined &&
        recentChangesStore.getChange(receipt.changeId) === null
      ) {
        recentChangesStore.recordChange({
          changeId: receipt.changeId,
          nodeId: oldNode.id,
          relativePath: oldTarget.relativePath,
          tier,
          category: supersedeCategory,
          summary,
          beforeMarkdown: oldNode.rawMarkdown,
          afterMarkdown: supersededMarkdown,
          gitCommitSha: null,
          origin: supersedeOrigin,
          nodeTitle: oldNode.title,
          userDirectedQuote: null,
          transcriptVerified: null,
          proposalId,
        });
      }
      supersededNodeIds.push(oldNode.id);
      modifiedRelativePaths.push(oldTarget.relativePath);

      if (isEligibleUpstream(oldNode.type, oldNode.status, "superseded")) {
        upstreamEvents.push({
          beforeUpstream: oldNode,
          afterUpstream: oldNode,
          reason: "superseded",
        });
      }
    }
  }

  // Contract B Event 2: material edit of an existing local eligible upstream node.
  if (
    existingPrimaryNode !== null &&
    isLocalVaultNode(existingPrimaryNode) &&
    isEligibleUpstream(
      existingPrimaryNode.type,
      existingPrimaryNode.status,
      primaryWrittenNode.status,
    ) &&
    isMaterialUpstreamChange(existingPrimaryNode, primaryWrittenNode)
  ) {
    upstreamEvents.push({
      beforeUpstream: existingPrimaryNode,
      afterUpstream: primaryWrittenNode,
      reason: "changed",
    });
  }

  // Contract B: 1-hop downstream `needs_review: true` cascade (non-recursive, local-only).
  const flaggedSet = new Set<string>();
  for (const event of upstreamEvents) {
    const downstreamIds = new Set<string>();
    const upstreamId = event.beforeUpstream.id;
    for (const node of snapshot.nodes) {
      if ((node.links["derives-from"] ?? []).includes(upstreamId)) {
        downstreamIds.add(node.id);
      }
    }
    for (const constrainedId of event.beforeUpstream.links.constrains ?? []) {
      downstreamIds.add(constrainedId);
    }
    for (const constrainedId of event.afterUpstream.links.constrains ?? []) {
      downstreamIds.add(constrainedId);
    }

    const sortedDownstreamIds = [...downstreamIds].sort(compareUtf16);
    for (const downstreamId of sortedDownstreamIds) {
      if (
        downstreamId === upstreamId ||
        downstreamId === primaryWrittenNode.id ||
        flaggedSet.has(downstreamId)
      ) {
        continue;
      }
      const dNode = findSnapshotNode(snapshot, downstreamId);
      if (dNode === null) {
        continue;
      }
      if (!isLocalVaultNode(dNode)) {
        continue;
      }
      if (!DOWNSTREAM_STALENESS_TYPES.has(dNode.type)) {
        continue;
      }
      if (
        dNode.status === "superseded" ||
        dNode.status === "archived" ||
        dNode.needsReview === true
      ) {
        continue;
      }
      const flaggedMarkdown = setFrontmatterScalar(dNode.rawMarkdown, "needs_review", "true");
      if (flaggedMarkdown === null) {
        continue;
      }
      const dTarget = resolveVaultWriteTarget(
        runtime.workspacePath,
        snapshot.manifest,
        dNode.provenance.relativePath,
      );
      const summary =
        event.reason === "superseded"
          ? `Flagged "${dNode.title}" for review after upstream "${event.beforeUpstream.title}" was superseded`
          : `Flagged "${dNode.title}" for review after upstream "${event.afterUpstream.title}" changed`;
      const receipt = recordVaultWriteAndQueueBackgroundSync({
        workspacePath: runtime.workspacePath,
        markdown: flaggedMarkdown,
        receipt: {
          nodeId: dNode.id,
          targetRelativePath: dTarget.relativePath,
          tier,
          category: "housekeeping",
          summary,
          gitCommitSha: null,
          origin: cascadeOrigin,
          nodeTitle: dNode.title,
          userDirectedQuote: null,
          transcriptVerified: null,
          proposalId,
        },
        ...(recentChangesOptions !== undefined ? { options: recentChangesOptions } : {}),
      });
      if (
        recentChangesStore !== undefined &&
        recentChangesStore.getChange(receipt.changeId) === null
      ) {
        recentChangesStore.recordChange({
          changeId: receipt.changeId,
          nodeId: dNode.id,
          relativePath: dTarget.relativePath,
          tier,
          category: "housekeeping",
          summary,
          beforeMarkdown: dNode.rawMarkdown,
          afterMarkdown: flaggedMarkdown,
          gitCommitSha: null,
          origin: cascadeOrigin,
          nodeTitle: dNode.title,
          userDirectedQuote: null,
          transcriptVerified: null,
          proposalId,
        });
      }
      flaggedSet.add(dNode.id);
      flaggedStaleNodeIds.push(dNode.id);
      modifiedRelativePaths.push(dTarget.relativePath);
    }
  }

  return {
    supersededNodeIds: [...new Set(supersededNodeIds)].sort(compareUtf16),
    flaggedStaleNodeIds: [...new Set(flaggedStaleNodeIds)].sort(compareUtf16),
    modifiedRelativePaths,
  };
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
  const allowSupersedeFlip =
    (candidate.status === "ratified-decision" || candidate.status === "active-truth") &&
    ((candidate.links.supersedes?.length ?? 0) > 0 ||
      (operation === "supersede-node" && Boolean(supersedesNodeId)));
  const cascadeResult = applySupersedeAndStalenessCascade({
    runtime,
    snapshot: prepared.snapshot,
    operation,
    primaryWrittenNode: candidate,
    existingPrimaryNode: existingById,
    supersedesNodeId,
    allowSupersedeFlip,
    tier: "auto-saved",
    supersedeCategory: null,
    supersedeOrigin: "your-edit",
    cascadeOrigin: "auto-saved",
    proposalId: null,
    recentChangesOptions:
      options !== undefined || author.length > 0
        ? {
            ...(options ?? {}),
            ...(author.length > 0
              ? { author: { name: author, email: `${author}@wikiwiz.local` } }
              : {}),
          }
        : undefined,
  });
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
    ...(cascadeResult.supersededNodeIds.length > 0
      ? { supersededNodeIds: cascadeResult.supersededNodeIds }
      : {}),
    ...(cascadeResult.flaggedStaleNodeIds.length > 0
      ? { flaggedStaleNodeIds: cascadeResult.flaggedStaleNodeIds }
      : {}),
  };
}
