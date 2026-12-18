/**
 * Host Entrypoint (`"." -> "./dist/index.js"`, Node ESM) for `wikiwiz-dsh-plugin`.
 *
 * Delegates Cordis Host activation (`name`, `apply`) to `./host/index.js` so `WOS-5`
 * (`packages/dsh-plugin/src/host/**`) owns all Host tool, skill, and RPC implementation
 * without needing to touch the package root barrel.
 */

export * from "./contracts/index.js";
export * from "./host/index.js";
