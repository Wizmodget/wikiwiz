/**
 * Public Barrel for `wikiwiz-dsh-plugin/contracts` (`src/contracts/index.ts`).
 *
 * Locked upstream by `WOS-4` (`[Frontier]`) so downstream Cut 2 `[Economy]` sessions
 * (`WOS-5`, `WOS-6`, `WOS-7`, `WOS-8`) share exact Host SDK, `/api/wikiwiz/rpc` wire,
 * and WikiWeb view mount contracts without file-level write-scope collisions.
 */

export * from "./dsh-sdk.js";
export * from "./rpc.js";
export * from "./host-prompts.js";
export * from "./views.js";
