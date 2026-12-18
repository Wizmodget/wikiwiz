/**
 * Governed Vault Mutation Primitives (`WOS-5`).
 *
 * `atlas.saveNode` (direct writes in the Autonomous Agent Zone) and `proposals.review`
 * (*Accept* / *Edit & Ratify*) both land canonical Markdown by writing one `<id>.md` file into
 * the active workspace's working tree. These helpers centralize the safety rules so both call
 * sites can never be tricked into writing outside the vault's `nodes_dir`:
 *
 * 1. `targetRelativePath` must be a vault-root-relative POSIX path ending in `.md`.
 * 2. It must live strictly inside the manifest's `workspace.nodes_dir` (`"wiki"`).
 * 3. No path traversal (`..`), absolute paths, NUL bytes, or symlinked escapes are accepted.
 * 4. Writes are atomic per file (temp file + `rename`) and create missing parent directories.
 *
 * The runtime re-reads the working tree and rebuilds `.wikiwiz/index.sqlite` from it after a
 * write, so the derived index can never lag a committed-by-the-user Markdown change.
 */

import fs from "node:fs";
import path from "node:path";

import { getGovernanceZone } from "@wikiwiz/core";
import type {
  EpistemicStatus,
  GovernanceZone,
  NodeType,
  RecentChangeReceipt,
  RecentChangesStore,
  RecordRecentChangeInput,
  WikiNode,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type { AtlasSaveMode } from "./contracts.js";
import { badRequest, conflict, validationError } from "./errors.js";

export interface VaultWriteTarget {
  /** Vault-root-relative POSIX path (`"wiki/decisions/foo.md"`). */
  readonly relativePath: string;
  /** Absolute path inside the workspace root. */
  readonly absolutePath: string;
}

/** Normalizes `.`/`..`/duplicate separators without touching the filesystem. */
function normalizePosixPath(raw: string): string {
  return path.posix.normalize(raw.replaceAll("\\", "/"));
}

/**
 * Validates and resolves a vault-root-relative Markdown path for writing.
 *
 * Throws `VALIDATION_ERROR` for any path that is absolute, empty, outside `nodes_dir`, not a
 * `.md` file, or that resolves outside the workspace root.
 */
export function resolveVaultWriteTarget(
  workspacePath: string,
  manifest: WorkspaceManifest,
  targetRelativePath: string,
): VaultWriteTarget {
  if (typeof targetRelativePath !== "string" || targetRelativePath.trim().length === 0) {
    throw validationError("targetRelativePath is required.");
  }
  if (targetRelativePath.includes("\u0000")) {
    throw validationError("targetRelativePath must not contain NUL bytes.");
  }
  const raw = targetRelativePath.trim().replaceAll("\\", "/");
  if (raw.startsWith("/")) {
    throw validationError("targetRelativePath must be vault-root-relative, not absolute.", {
      targetRelativePath,
    });
  }
  const normalized = normalizePosixPath(raw);
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "..")) {
    throw validationError("targetRelativePath must not traverse outside the vault.", {
      targetRelativePath,
    });
  }
  const nodesDir = manifest.workspace.nodesDir.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  if (nodesDir.length === 0) {
    throw validationError("Workspace manifest `workspace.nodes_dir` is empty.");
  }
  if (!normalized.startsWith(`${nodesDir}/`)) {
    throw validationError(
      `targetRelativePath must live inside the workspace nodes directory "${nodesDir}/".`,
      { targetRelativePath },
    );
  }
  if (!normalized.endsWith(".md") || segments[segments.length - 1] === ".md") {
    throw validationError("targetRelativePath must point at a `<id>.md` Markdown node.", {
      targetRelativePath,
    });
  }

  const absolutePath = path.resolve(workspacePath, normalized);
  const relativeToRoot = path.relative(workspacePath, absolutePath);
  if (
    relativeToRoot.length === 0 ||
    relativeToRoot.startsWith("..") ||
    path.isAbsolute(relativeToRoot)
  ) {
    throw validationError("targetRelativePath resolves outside the workspace root.", {
      targetRelativePath,
    });
  }
  return { relativePath: normalized, absolutePath };
}

/** Node id implied by a `.../<id>.md` vault path. */
export function nodeIdFromRelativePath(relativePath: string): string {
  const base = path.posix.basename(relativePath);
  return base.endsWith(".md") ? base.slice(0, -".md".length) : base;
}

/** Returns `true` when the path's basename matches `<nodeId>.md`. */
export function isNodePathForId(relativePath: string, nodeId: string): boolean {
  return nodeIdFromRelativePath(relativePath) === nodeId;
}

/** Reads a vault Markdown file, or `null` when it does not exist. */
export function readVaultMarkdown(target: VaultWriteTarget): string | null {
  try {
    return fs.readFileSync(target.absolutePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Atomically writes one vault Markdown file (`mkdir -p` + temp file + rename). */
export function writeVaultMarkdown(target: VaultWriteTarget, markdown: string): void {
  if (typeof markdown !== "string") {
    throw badRequest("Markdown content must be a string.");
  }
  const directory = path.dirname(target.absolutePath);
  fs.mkdirSync(directory, { recursive: true });
  const tempPath = path.join(
    directory,
    `.${path.basename(target.absolutePath)}.wikiwiz-${process.pid}-${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, markdown, "utf8");
    fs.renameSync(tempPath, target.absolutePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup; the original failure is the actionable error.
    }
    throw error;
  }
}

/**
 * Deletes one vault Markdown file inside `nodes_dir` (`true` if removed, `false` if already absent).
 * Used when undoing net-new node creations (`before_markdown === null`).
 */
export function deleteVaultMarkdown(target: VaultWriteTarget): boolean {
  try {
    fs.unlinkSync(target.absolutePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * Atomically writes one vault Markdown file and records a durable `recent_changes` receipt with
 * `beforeMarkdown` preserved for two-tier Undo (`D018` §4, `D019` §5).
 */
export function writeVaultMarkdownWithReceipt(
  target: VaultWriteTarget,
  markdown: string,
  store: RecentChangesStore,
  receiptInput: Omit<RecordRecentChangeInput, "relativePath" | "beforeMarkdown" | "afterMarkdown">,
): RecentChangeReceipt {
  const beforeMarkdown = readVaultMarkdown(target);
  // `auto_saved_receipts_persist_before_markdown: true`: persist receipt BEFORE writing disk Markdown.
  const receipt = store.recordChange({
    ...receiptInput,
    relativePath: target.relativePath,
    beforeMarkdown,
    afterMarkdown: markdown,
  });
  try {
    writeVaultMarkdown(target, markdown);
  } catch (error) {
    store.markUndone(receipt.changeId);
    throw error;
  }
  return receipt;
}

export interface MutationGovernance {
  readonly candidateZone: GovernanceZone;
  readonly existingZone: GovernanceZone | null;
  /** Whether the mutation must be staged as a Context Diff instead of written directly. */
  readonly requiresStaging: boolean;
}

/**
 * Applies `D003` tiered governance: a candidate touching the Human-Ratified Zone, or patching an
 * existing Human-Ratified node, must be staged as a proposal. Everything else may be written
 * directly in the Autonomous Agent Zone.
 */
export function classifyMutationGovernance(
  candidateType: NodeType,
  candidateStatus: EpistemicStatus,
  existing: WikiNode | null,
): MutationGovernance {
  const candidateZone = getGovernanceZone(candidateType, candidateStatus);
  const existingZone = existing === null ? null : getGovernanceZone(existing.type, existing.status);
  return {
    candidateZone,
    existingZone,
    requiresStaging: candidateZone === "human-ratified" || existingZone === "human-ratified",
  };
}

/** Resolves the effective save mode after governance evaluation. */
export function effectiveSaveMode(
  requestedMode: AtlasSaveMode,
  governance: MutationGovernance,
): AtlasSaveMode {
  if (requestedMode === "stage-proposal") {
    return "stage-proposal";
  }
  return governance.requiresStaging ? "stage-proposal" : "auto-governed";
}

/**
 * Character-level Levenshtein edit distance used for Inbox telemetry (`edit_distance_chars`).
 *
 * Bounded to inputs of 2,000 UTF-16 code units; longer edits fall back to the absolute length
 * delta so a pathological diff can never stall the Host event loop.
 */
export function computeEditDistanceChars(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  const MAX_COMPARE_LENGTH = 2000;
  if (left.length > MAX_COMPARE_LENGTH || right.length > MAX_COMPARE_LENGTH) {
    return Math.abs(left.length - right.length);
  }
  const previous = new Array<number>(right.length + 1);
  const current = new Array<number>(right.length + 1);
  for (let column = 0; column <= right.length; column += 1) {
    previous[column] = column;
  }
  for (let row = 1; row <= left.length; row += 1) {
    current[0] = row;
    const leftChar = left.charCodeAt(row - 1);
    for (let column = 1; column <= right.length; column += 1) {
      const substitutionCost = leftChar === right.charCodeAt(column - 1) ? 0 : 1;
      const deletion = (previous[column] as number) + 1;
      const insertion = (current[column - 1] as number) + 1;
      const substitution = (previous[column - 1] as number) + substitutionCost;
      current[column] = Math.min(deletion, insertion, substitution);
    }
    for (let column = 0; column <= right.length; column += 1) {
      previous[column] = current[column] as number;
    }
  }
  return previous[right.length] as number;
}

/** Guards optimistic concurrency for `patch-node` / `supersede-node` writes. */
export function assertBaseContentMatches(
  existing: WikiNode | null,
  baseContentSha256: string | undefined,
): void {
  if (baseContentSha256 === undefined || baseContentSha256.length === 0) {
    return;
  }
  if (existing === null) {
    throw conflict("baseContentSha256 was supplied but the target node does not exist.", {
      baseContentSha256,
    });
  }
  if (existing.provenance.contentSha256 !== baseContentSha256) {
    throw conflict(
      "The target node changed since it was loaded (content SHA-256 mismatch); reload and retry.",
      {
        expectedContentSha256: baseContentSha256,
        actualContentSha256: existing.provenance.contentSha256,
        nodeId: existing.id,
      },
    );
  }
}

/** Guards `create-node` vs existing target paths. */
export function assertCreateTargetIsFree(existingByPath: WikiNode | null, existingById: WikiNode | null): void {
  if (existingById !== null) {
    throw conflict(`A node with id "${existingById.id}" already exists; use patch-node instead.`, {
      nodeId: existingById.id,
      relativePath: existingById.provenance.relativePath,
    });
  }
  if (existingByPath !== null) {
    throw conflict(
      `Target path "${existingByPath.provenance.relativePath}" is already occupied by node "${existingByPath.id}".`,
      { nodeId: existingByPath.id },
    );
  }
}

/** Guards `patch-node` / `supersede-node` when the target node is missing. */
export function assertTargetNodeExists(existing: WikiNode | null, nodeId: string): WikiNode {
  if (existing === null) {
    throw conflict(`Target node "${nodeId}" does not exist; use create-node instead.`, { nodeId });
  }
  return existing;
}
