/**
 * Canonical Git-Tree Vault Reader, YAML Parser, and `wikiwiz verify` Diagnostic Contracts.
 *
 * Enforces `D001`: canonical reads resolve via `refs/heads/main` (or an explicit Git ref),
 * never blindly trusting a potentially drifted primary working tree unless `worktree` mode
 * is explicitly requested for local pre-commit verification.
 */

import {
  isNodeOriginKind,
  resolveEffectiveBoundaryMode,
  type NodeOriginKind,
  type NodeProvenance,
  type VaultRole,
  type WikiNode,
  type WorkspaceManifest,
} from "./ontology.js";

export type VaultReadMode = "git-ref" | "worktree";

/**
 * Ordered Git ref fallback sequence when `mode === "git-ref"`, no explicit `gitRef` override is
 * passed by the caller, and `refs/heads/main` does not exist (`D008`, `WOS-51` / `WOS-52`).
 *
 * Explicit caller-pinned `gitRef` values never fall back silently and still throw `UNRESOLVABLE_REF`.
 */
export const DEFAULT_GIT_REF_FALLBACKS = [
  "refs/heads/main",
  "refs/heads/master",
  "HEAD",
  "worktree",
] as const;

export type DefaultGitRefFallback = (typeof DEFAULT_GIT_REF_FALLBACKS)[number];

export type PorcelainOverlayAction = "overlay" | "delete" | "ignore";

/**
 * Classifies a 2-character `git status --porcelain` `XY` status code for the dirty-aware
 * primary-vault `wiki/` overlay (`D008`, `WOS-51` / `WOS-52`):
 * - `"overlay"`: working-tree or index has uncommitted content (`M`, `A`, `??`, `R`, `C`, `T`, `U`) and is not deleted on disk.
 * - `"delete"`: tracked `.md` file was deleted in the working tree (`Y === "D"`) or staged for deletion (`X === "D"` with clean `Y`).
 * - `"ignore"`: clean unmodified (`"  "`), ignored (`"!!"`), or empty status — `D001` invariant: never shadow `refs/heads/main`.
 */
export function classifyPorcelainOverlayStatus(xyStatus: string): PorcelainOverlayAction {
  if (typeof xyStatus !== "string" || xyStatus.length < 2) {
    return "ignore";
  }
  const xy = xyStatus.slice(0, 2);
  if (xy === "  " || xy === "!!") {
    return "ignore";
  }
  if (xy === "??") {
    return "overlay";
  }
  const x = xy[0] ?? " ";
  const y = xy[1] ?? " ";
  if (y === "D" || (x === "D" && y === " ")) {
    return "delete";
  }
  if (
    x === "M" ||
    x === "A" ||
    x === "R" ||
    x === "C" ||
    x === "T" ||
    x === "U" ||
    y === "M" ||
    y === "A" ||
    y === "R" ||
    y === "C" ||
    y === "T" ||
    y === "U"
  ) {
    return "overlay";
  }
  return "ignore";
}

export interface ResolveCanonicalVaultRootOptions {
  /** Maximum ancestor directories climbed while searching upward for `.wikiwiz/config.yaml` (defaults to `64`). */
  readonly maxAncestorDepth?: number;
}

/**
 * Locked contract for `resolveCanonicalVaultRoot(candidateDir, options?)` (`D008`, `WOS-51` / `WOS-52`):
 *
 * 1. Climbs upward from `candidateDir` to the nearest ancestor containing `.wikiwiz/config.yaml`
 *    (returning `null` when `candidateDir` is blank, unreadable, or not inside any WikiWiz vault).
 * 2. When that directory is a linked `git worktree` (`.git` file or `git rev-parse --path-format=absolute --git-common-dir`
 *    pointing to `<primaryRepo>/.git`) AND `<primaryRepo>/.wikiwiz/config.yaml` exists with the same
 *    `workspace.id`, returns `realpathSync(<primaryRepo>)` so `.wikiwiz/*.sqlite` sidecars and captured
 *    `exploratory` notes never fragment across `.worktrees/*`.
 * 3. Otherwise returns `realpathSync(<nearestVaultRoot>)`.
 */
export type CanonicalVaultRootResolver = (
  candidateDir: string,
  options?: ResolveCanonicalVaultRootOptions,
) => string | null;

export interface GitTreeReadOptions {
  /** Path to the target repository/worktree root. */
  readonly workspaceRoot: string;
  /**
   * Read mode:
   * - `"git-ref"` (default): reads `.wikiwiz/config.yaml` and canonical `wiki/` Markdown files from the Git object store.
   * - `"worktree"`: reads current working tree files directly (used only by explicit `wikiwiz verify --worktree`).
   */
  readonly mode?: VaultReadMode;
  /**
   * Explicit Git ref override when `mode === "git-ref"`.
   * When omitted, resolves `manifest.storage.canonicalRef` and falls back across `fallbackRefs`
   * (`DEFAULT_GIT_REF_FALLBACKS`: `refs/heads/main` -> `refs/heads/master` -> `HEAD` -> `"worktree"`).
   * When explicitly provided by a caller, an unresolvable ref throws `VaultReadError("UNRESOLVABLE_REF")`.
   */
  readonly gitRef?: string;
  /**
   * Ordered fallback refs tried when `mode === "git-ref"`, `gitRef` is omitted, and `refs/heads/main`
   * does not exist (`D008`, `WOS-51` / `WOS-52`). Defaults to `DEFAULT_GIT_REF_FALLBACKS`.
   */
  readonly fallbackRefs?: readonly string[];
  /**
   * Dirty-aware primary-vault `wiki/` overlay (`D008`, `WOS-51` / `WOS-52`):
   * When `true` in `"git-ref"` mode, inspects `git status --porcelain -z --untracked-files=all -- <nodesDir>/`
   * on the canonical primary vault root, overlaying ONLY modified/added/untracked (`M`, `A`, `??`) `.md` files
   * and dropping deleted (`D`) `.md` files relative to the primary root's own `HEAD`.
   * Clean unmodified files in a drifted primary checkout NEVER overwrite newer blobs from `refs/heads/main` (`D001`).
   */
  readonly overlayDirtyPrimaryWorktree?: boolean;
  /**
   * Whether to load and merge inherited parent vault nodes configured via `workspace.inherits_from`
   * (`arch-federated-context-and-execution-seam` §1, `D012`). Defaults to `true` when effective boundary mode permits.
   */
  readonly includeInherited?: boolean;
  /**
   * Whether to load and merge opt-in 1-hop sibling peer vault nodes configured via `workspace.peers`
   * (`D012`, `WOS-80`). Defaults to `true` when `boundaryMode === "peers"`, and MUST be set to `false`
   * while reading peer vaults so `A -> B -> C` never leaks `C` transitively into `A`.
   */
  readonly includePeers?: boolean;
}

export interface RawVaultFile {
  readonly workspaceId: string;
  readonly vaultRole: VaultRole;
  readonly inherited: boolean;
  readonly originKind?: NodeOriginKind;
  readonly originWorkspaceId?: string;
  readonly originWorkspaceName?: string;
  readonly relativePath: string;
  readonly rawMarkdown: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly blobSha: string | null;
  readonly contentSha256: string;
}

/**
 * Summary metadata for one linked sibling peer vault loaded in `"peers"` boundary mode (`D012`, `WOS-78` / `WOS-80`).
 */
export interface PeerVaultSummary {
  readonly workspaceId: string;
  readonly workspaceName?: string;
  readonly workspaceRoot: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly nodeCount: number;
}

export interface VaultSnapshot {
  readonly manifest: WorkspaceManifest;
  readonly workspaceRoot: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly inheritedCommitSha: string | null;
  /** Deterministic ID-sorted canonical nodes (local workspace nodes shadow inherited/peer IDs on collision). */
  readonly nodes: readonly WikiNode[];
  /** Structural/schema diagnostics emitted while loading and validating the snapshot. */
  readonly diagnostics: readonly NodeDiagnostic[];
  /** Optional sorted vault-relative paths overlaid or deleted via `overlayDirtyPrimaryWorktree` (`D008`). */
  readonly overlaidPaths?: readonly string[];
  /** Optional summaries of linked 1-hop sibling peer vaults merged under `"peers"` mode (`D012`). */
  readonly peerSnapshots?: readonly PeerVaultSummary[];
}

export type NodeDiagnosticSeverity = "error" | "warning";

export const NODE_DIAGNOSTIC_CODES = [
  "MISSING_MANIFEST",
  "INVALID_MANIFEST",
  "MISSING_WIKI_DIR",
  "MISSING_FRONTMATTER",
  "YAML_SYNTAX_ERROR",
  "MISSING_NODE_ID",
  "FILENAME_ID_MISMATCH",
  "DUPLICATE_NODE_ID",
  "SHADOWED_INHERITED_NODE",
  "INVALID_NODE_TYPE",
  "INVALID_EPISTEMIC_STATUS",
  "INVALID_DELIVERY_STATE",
  "INVALID_NAV_TITLE",
  "INVALID_TOPIC",
  "INVALID_OWNERS",
  "INVALID_SCOPE_SELECTOR",
  "INVALID_INVARIANTS",
  "UNKNOWN_LINK_VERB",
  "INVALID_LINK_TARGET",
  "BROKEN_TYPED_LINK",
  "BROKEN_WIKILINK",
  "SELF_REFERENTIAL_LINK",
  "SUPERSEDES_CYCLE",
  "UNMARKED_SUPERSEDED_TARGET",
] as const;

export type NodeDiagnosticCode = (typeof NODE_DIAGNOSTIC_CODES)[number];

export interface NodeDiagnostic {
  readonly code: NodeDiagnosticCode;
  readonly severity: NodeDiagnosticSeverity;
  readonly message: string;
  readonly relativePath?: string;
  readonly nodeId?: string;
  readonly line?: number;
}

export interface GraphVerificationReport {
  readonly ok: boolean;
  readonly workspaceId: string;
  readonly sourceRef: string;
  readonly commitSha: string | null;
  readonly nodeCount: number;
  readonly inheritedNodeCount: number;
  readonly typedEdgeCount: number;
  readonly wikilinkCount: number;
  readonly durationMs: number;
  readonly diagnostics: readonly NodeDiagnostic[];
}

export interface VaultReadProvider {
  readSnapshot(options: GitTreeReadOptions): VaultSnapshot;
  verifyGraph(options: GitTreeReadOptions): GraphVerificationReport;
  /** Optional primary-vault canonical root resolver (`D008`, `WOS-52`). */
  resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
}

/* -------------------------------------------------------------------------------------------- */
/* Origin provenance & deterministic vault snapshot digest (`D012`, `WOS-78` / `WOS-80` / `WOS-81`) */
/* -------------------------------------------------------------------------------------------- */

/**
 * Resolves the effective `NodeOriginKind` for one node's provenance (`D012`).
 * Falls back to `"inherited-parent"` when `inherited === true` and no explicit origin is recorded,
 * so pre-`D012` inherited nodes still surface an honest upstream classification.
 */
export function resolveNodeOriginKind(
  provenance: Pick<NodeProvenance, "originKind" | "inherited">,
): NodeOriginKind {
  if (isNodeOriginKind(provenance.originKind)) {
    return provenance.originKind;
  }
  return provenance.inherited ? "inherited-parent" : "local";
}

/**
 * SHA-256 round constants (FIPS 180-4 §4.2.2).
 *
 * Browser-bundle invariant: this module is re-exported by
 * `packages/dsh-plugin/src/contracts/rpc.ts` via `export *`, so it must never import
 * `node:crypto` or `node:buffer`. The digest below is a pure dependency-free implementation
 * verified byte-for-byte against `node:crypto` `createHash("sha256")`.
 */
const SHA256_ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INITIAL_STATE = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotateRight32(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/**
 * Pure, deterministic lowercase hex SHA-256 over UTF-8 bytes (FIPS 180-4), with zero `node:*`
 * imports so compiled `@wikiwiz/core` contract modules stay safe inside `dist/client.js`.
 */
export function computeUtf8Sha256Hex(text: string): string {
  const message = new TextEncoder().encode(text);
  const bitLength = message.length * 8;
  const paddedLength = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const state = new Uint32Array(SHA256_INITIAL_STATE);
  const schedule = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      schedule[index] = view.getUint32(offset + index * 4);
    }
    for (let index = 16; index < 64; index += 1) {
      const w15 = schedule[index - 15] as number;
      const w2 = schedule[index - 2] as number;
      const sigma0 = (rotateRight32(w15, 7) ^ rotateRight32(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const sigma1 = (rotateRight32(w2, 17) ^ rotateRight32(w2, 19) ^ (w2 >>> 10)) >>> 0;
      schedule[index] =
        ((schedule[index - 16] as number) +
          sigma0 +
          (schedule[index - 7] as number) +
          sigma1) >>>
        0;
    }

    let a = state[0] as number;
    let b = state[1] as number;
    let c = state[2] as number;
    let d = state[3] as number;
    let e = state[4] as number;
    let f = state[5] as number;
    let g = state[6] as number;
    let h = state[7] as number;

    for (let index = 0; index < 64; index += 1) {
      const sum1 = (rotateRight32(e, 6) ^ rotateRight32(e, 11) ^ rotateRight32(e, 25)) >>> 0;
      const choose = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 =
        (h +
          sum1 +
          choose +
          (SHA256_ROUND_CONSTANTS[index] as number) +
          (schedule[index] as number)) >>>
        0;
      const sum0 = (rotateRight32(a, 2) ^ rotateRight32(a, 13) ^ rotateRight32(a, 22)) >>> 0;
      const majority = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (sum0 + majority) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    state[0] = ((state[0] as number) + a) >>> 0;
    state[1] = ((state[1] as number) + b) >>> 0;
    state[2] = ((state[2] as number) + c) >>> 0;
    state[3] = ((state[3] as number) + d) >>> 0;
    state[4] = ((state[4] as number) + e) >>> 0;
    state[5] = ((state[5] as number) + f) >>> 0;
    state[6] = ((state[6] as number) + g) >>> 0;
    state[7] = ((state[7] as number) + h) >>> 0;
  }

  let hex = "";
  for (const word of state) {
    hex += word.toString(16).padStart(8, "0");
  }
  return hex;
}

function compareStringsCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Deterministic, pure vault snapshot digest (`D012`, `WOS-78` / `WOS-81`).
 *
 * Canonical input is a SHA-256 over:
 * 1. Snapshot ref/commit provenance (`sourceRef`, `commitSha`, `inheritedCommitSha`) plus
 *    manifest identity and boundary fields (`schemaVersion`, `workspace.id`, `name`, `role`,
 *    effective `boundaryMode` via `resolveEffectiveBoundaryMode`, trimmed `inheritsFrom`,
 *    deduplicated code-unit-sorted `peers`, `siloId`, `collectionId`, `nodesDir`).
 * 2. Node count plus deterministically tuple-sorted
 *    `(id, originKind, contentSha256, inherited, relativePath, originWorkspaceId, originWorkspaceName)` entries.
 *
 * Including ref/commit, `relativePath`, and upstream workspace attribution guarantees that moving
 * a node across subdirectories, switching `worktree` <-> `git-ref` mode, or renaming an upstream
 * parent/peer vault invalidates `index_meta.snapshot_digest` cleanly (`WOS-81`).
 */
export function computeVaultSnapshotDigest(snapshot: VaultSnapshot): string {
  const workspace = snapshot.manifest.workspace;
  const peers = [
    ...new Set(
      (workspace.peers ?? [])
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ].sort(compareStringsCodeUnit);

  const trimOrNull = (value: string | undefined): string | null => {
    if (typeof value !== "string") {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const canonicalNodes = snapshot.nodes
    .map((node) => ({
      id: node.id,
      originKind: resolveNodeOriginKind(node.provenance),
      contentSha256: node.provenance.contentSha256,
      inherited: Boolean(node.provenance.inherited),
      relativePath: node.provenance.relativePath,
      originWorkspaceId: node.provenance.originWorkspaceId ?? node.provenance.workspaceId,
      originWorkspaceName: node.provenance.originWorkspaceName ?? null,
    }))
    .sort(
      (left, right) =>
        compareStringsCodeUnit(left.id, right.id) ||
        compareStringsCodeUnit(left.originKind, right.originKind) ||
        compareStringsCodeUnit(left.contentSha256, right.contentSha256) ||
        Number(left.inherited) - Number(right.inherited) ||
        compareStringsCodeUnit(left.relativePath, right.relativePath) ||
        compareStringsCodeUnit(left.originWorkspaceId, right.originWorkspaceId) ||
        compareStringsCodeUnit(left.originWorkspaceName ?? "", right.originWorkspaceName ?? ""),
    );

  const canonicalPayload = JSON.stringify({
    schemaVersion: snapshot.manifest.schemaVersion,
    sourceRef: snapshot.sourceRef,
    commitSha: snapshot.commitSha ?? null,
    inheritedCommitSha: snapshot.inheritedCommitSha ?? null,
    workspace: {
      id: workspace.id,
      name: workspace.name,
      role: workspace.role,
      boundaryMode: resolveEffectiveBoundaryMode(workspace),
      inheritsFrom: trimOrNull(workspace.inheritsFrom),
      peers,
      siloId: trimOrNull(workspace.siloId),
      collectionId: trimOrNull(workspace.collectionId),
      nodesDir: workspace.nodesDir,
    },
    nodeCount: canonicalNodes.length,
    nodes: canonicalNodes,
  });

  return computeUtf8Sha256Hex(canonicalPayload);
}
