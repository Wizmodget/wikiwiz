/**
 * Execution Seam barrel (`WOS-17`, `Cut 3`).
 *
 * Surfaces the V1 `linear://` adapter (`linear-adapter.ts`), the injected GraphQL transport
 * seam (`linear-graphql-client.ts`), and the multi-scheme registry (`registry.ts`) that later
 * wires into the `@wikiwiz/core` root barrel.
 *
 * The root `packages/core/src/index.ts` barrel is owned by the downstream `WOS-20` wiring
 * ticket (it spans all three parallel Cut 3 tracks) and is intentionally not touched here.
 *
 * Offline guarantee: nothing in this barrel performs network I/O at import time. The live
 * `fetch` transport is constructed lazily and only when a caller injects no transport.
 */

export * from "./linear-graphql-client.js";
export * from "./linear-adapter.js";
export * from "./registry.js";
