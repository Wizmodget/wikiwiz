/**
 * Internal parsing seam types for `@wikiwiz/core/parser` (locked for `WOS-9`).
 *
 * `packages/core/src/parser/**` (zero-dependency YAML subset parser, manifest parser,
 * canonical node parser) produces these values. `packages/core/src/git/**` (Git-object
 * vault reader, graph verifier) consumes them. The seam is intentionally narrow so the
 * Git reader never re-implements YAML/frontmatter parsing, and so both halves of `WOS-9`
 * are developed against exact signatures without touching the locked
 * `packages/core/src/contracts/**` module.
 *
 * Locked export surface of `packages/core/src/parser/index.ts`:
 *
 * ```ts
 * export * from "./types.js";
 * export { parseYamlDocument } from "./yaml.js";
 * export { parseWorkspaceManifest } from "./manifest.js";
 * export { serializeWorkspaceManifest } from "./manifest.js";
 * export {
 *   parseWikiNode,
 *   extractNodeTitle,
 *   extractWikilinks,
 *   computeContentSha256,
 * } from "./node.js";
 * ```
 *
 * Signatures:
 *
 * ```ts
 * parseYamlDocument(source: string, options?: ParseYamlOptions): YamlDocument;
 * parseWorkspaceManifest(rawYaml: string, options?: ParseManifestOptions): ParseWorkspaceManifestResult;
 * parseWikiNode(input: ParseWikiNodeInput): ParseWikiNodeResult;
 * extractNodeTitle(bodyMarkdown: string): string | null;
 * extractWikilinks(bodyMarkdown: string): readonly string[];
 * computeContentSha256(rawMarkdown: string): string;
 * ```
 */

import type {
  NodeDiagnostic,
  NodeOriginKind,
  VaultRole,
  WikiNode,
  WorkspaceManifest,
} from "../contracts/index.js";

/** Scalar value produced by the zero-dependency YAML subset parser. */
export type YamlScalar = string | number | boolean | null;

/** Nested mapping produced by the YAML subset parser. */
export interface YamlMapping {
  readonly [key: string]: YamlValue;
}

/** Recursive YAML subset value model: scalars, sequences, and mappings. */
export type YamlValue = YamlScalar | readonly YamlValue[] | YamlMapping;

/**
 * Deterministic result of parsing a YAML subset document (no external dependency).
 *
 * The parser never throws on malformed input: it recovers best-effort and reports
 * every failure as a line-accurate `YAML_SYNTAX_ERROR` diagnostic.
 */
export interface YamlDocument {
  /** Root mapping; `{}` for empty or comment-only input. */
  readonly value: YamlMapping;
  /**
   * 1-based, `lineOffset`-adjusted source line numbers keyed by dotted key path.
   * Examples: `"id"`, `"links.supersedes"`, `"ontology.packs"`,
   * `"invariants.ad_block_height_pt"`.
   *
   * Sequence values record BOTH the owning path (e.g. `"scopes"`, at the key line)
   * and each element line at `"<path>[i]"` (e.g. `"scopes[0]"`). Inline flow-array
   * elements share the owning key's line.
   */
  readonly keyLines: ReadonlyMap<string, number>;
  /** `YAML_SYNTAX_ERROR` diagnostics for malformed input (best-effort recovery). */
  readonly diagnostics: readonly NodeDiagnostic[];
}

export interface ParseYamlOptions {
  /**
   * Path reported on diagnostics (vault-root-relative POSIX, e.g.
   * `"wiki/decisions/D001-hybrid-git-markdown-storage.md"`).
   */
  readonly relativePath?: string;
  /**
   * 1-based line offset added to every reported line. Node frontmatter bodies start
   * at file line 2 (after the opening `---`), so `lineOffset: 1` yields file-accurate
   * line numbers. Defaults to `0`.
   */
  readonly lineOffset?: number;
}

export interface ParseManifestOptions {
  /** Path reported on diagnostics. Defaults to `".wikiwiz/config.yaml"`. */
  readonly relativePath?: string;
}

export interface ParseWorkspaceManifestResult {
  /** Parsed manifest; `null` when required schema fields are missing or invalid. */
  readonly manifest: WorkspaceManifest | null;
  /** `YAML_SYNTAX_ERROR` + `INVALID_MANIFEST` diagnostics. */
  readonly diagnostics: readonly NodeDiagnostic[];
}

/** Everything the parser needs to attach `NodeProvenance` to a canonical node. */
export interface ParseWikiNodeInput {
  /** Complete original UTF-8 Markdown document (frontmatter + body). */
  readonly rawMarkdown: string;
  /**
   * Vault-root-relative POSIX path, e.g.
   * `"wiki/decisions/D001-hybrid-git-markdown-storage.md"`.
   */
  readonly relativePath: string;
  readonly workspaceId: string;
  readonly vaultRole: VaultRole;
  readonly inherited: boolean;
  /** Explicit multi-workspace origin kind (`D012`, `WOS-80`); absent on pre-`D012` callers. */
  readonly originKind?: NodeOriginKind;
  /** Owning upstream/local workspace ID (`D012`); defaults to `workspaceId` when absent. */
  readonly originWorkspaceId?: string;
  /** Human-readable owning upstream/local workspace name (`D012`). */
  readonly originWorkspaceName?: string;
  /** Canonical ref or source descriptor (e.g. `"refs/heads/main"`, `"worktree"`). */
  readonly sourceRef: string;
  /** 40-char Git commit OID, or `null` for raw fixture/worktree trees. */
  readonly commitSha: string | null;
  /** 40-char Git blob OID, or `null` for raw fixture/worktree trees. */
  readonly blobSha: string | null;
}

export interface ParseWikiNodeResult {
  /** Parsed node; `null` only when no valid `--- ... ---` frontmatter block exists. */
  readonly node: WikiNode | null;
  /** Structural/schema diagnostics emitted while parsing this file. */
  readonly diagnostics: readonly NodeDiagnostic[];
}
