/**
 * `/api/wikiwiz/rpc` JSON Wire Contracts & Model-Facing Tool Schemas (`D013`, `WOS-89`).
 *
 * These contracts are **host-neutral**: the RPC envelope, the 19 locked method signatures, the
 * governance vocabularies, and the seven model-facing tool schemas are identical for DSH, MCP,
 * Code-OSS, and the CLI. `WOS-87` moved the single implementation to
 * `@wikiwiz/runtime/contracts` so every harness compiles against the same bytes instead of a
 * drifting copy.
 *
 * This module stays as the stable `wikiwiz-dsh-plugin/contracts` specifier so downstream DSH code
 * and the Sprint 1–9 suites keep importing from the path they already know.
 *
 * Browser-bundle invariant: `@wikiwiz/runtime/contracts` has zero `node:*` imports and `export *`
 * only over browser-safe `@wikiwiz/core` contract modules, so `dist/client.js` stays pure.
 */

export * from "@wikiwiz/runtime/contracts";
