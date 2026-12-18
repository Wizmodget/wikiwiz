/**
 * Public barrel for `@wikiwiz/core/git` (`WOS-9`).
 *
 * - `git-objects.js` — dependency-free Git plumbing (`rev-parse`/`ls-tree`/`cat-file`),
 *   the loud `VaultReadError` contract, the `D008` canonical primary-vault resolver
 *   (`resolveCanonicalVaultRoot`) and the `git status --porcelain -z` reader
 *   (`readWorktreePorcelainStatus`) behind the dirty overlay.
 * - `vault-reader.js` — canonical `GitRefVaultReadProvider` (git-ref + worktree
 *   modes, `D008` ref fallback and dirty primary-vault overlay, layered parent-vault
 *   inheritance) and `readVaultSnapshot`/`verifyVaultGraph`.
 * - `verify-graph.js` — pure `VaultSnapshot` graph verifier (`wikiwiz verify`).
 */

export * from "./git-objects.js";
export * from "./vault-reader.js";
export * from "./verify-graph.js";
