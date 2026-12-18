/**
 * Public Barrel for `@wikiwiz/core/contracts/index.js`.
 *
 * Locked upstream by `WOS-2` (`[Frontier]`) so parallel `[Economy]` implementation
 * waves share exact TypeScript types, SQLite v1 DDL constants, and golden fixtures
 * without file-level write-scope collisions.
 */

export * from "./ontology.js";
export * from "./validation.js";
export * from "./compiler.js";
export * from "./execution.js";
export * from "./proposals.js";
export * from "./metabolism.js";
export * from "./storage.js";
export * from "./ddl.js";
export * from "./fixtures.js";
