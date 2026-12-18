/**
 * Public barrel for `@wikiwiz/core` (`WOS-11`).
 *
 * `@wikiwiz/cli` and `wikiwiz-dsh-plugin` consume the whole core package from this root
 * entrypoint instead of reaching into individual sub-path modules. The locked contracts barrel
 * is re-exported first so every downstream module shares the exact same ontology, compiler,
 * storage, and diagnostic types.
 *
 * Browser bundles must not import this root barrel: it transitively embeds Node-only modules
 * (`node:sqlite`, `node:child_process`). The DSH plugin's browser-safe contract modules keep
 * importing the narrow `@wikiwiz/core/contracts/*.js` sub-paths instead.
 *
 * `WOS-20` also re-exports the Cut 3 execution seam, harvester, and gardener barrels so the CLI
 * (and scheduled metabolism jobs) can reach the whole engine from one entrypoint.
 */

export * from "./contracts/index.js";
export * from "./git/index.js";
export * from "./parser/index.js";
export * from "./storage/index.js";
export * from "./compiler/index.js";
export * from "./execution/index.js";
export * from "./harvester/index.js";
export * from "./gardener/index.js";

/*
 * `export *` cannot expose two modules that export the same name, so the one real collision is
 * resolved explicitly here:
 * - `execution/linear-adapter.ts` -> `extractCommitShas(text)` parses commit SHAs out of receipt
 *   text; this keeps the canonical unqualified name for tracker-side callers.
 * - `harvester/synthesizer.ts` -> `extractCommitShas(text, limit)` is the harvesting signal
 *   extractor; it stays reachable from the public barrel under an unambiguous alias.
 */
export { extractCommitShas } from "./execution/linear-adapter.js";
export { extractCommitShas as extractHarvesterCommitShas } from "./harvester/synthesizer.js";

