/**
 * Storage-layer barrel for the disposable WikiWiz SQLite sidecars (`WOS-10`).
 *
 * Surfaces the bootstrap layer (`sidecar.ts`), deterministic `L0`/`L1` digest generation
 * (`digest.ts`), safe FTS5 query construction (`fts-query.ts`), and the three store
 * implementations backed by the locked contracts in `packages/core/src/contracts/`:
 * `IndexStore`, `StagingStore`, and `TelemetryStore`.
 *
 * The package-level `packages/core/src/index.ts` barrel is owned by the downstream Cut 1
 * `@wikiwiz/core` barrel ticket (out of `WOS-10`'s write scope) and is intentionally not
 * touched here.
 */

export * from "./sidecar.js";
export * from "./digest.js";
export * from "./fts-query.js";
export * from "./index-store.js";
export * from "./staging-store.js";
export * from "./telemetry-store.js";
