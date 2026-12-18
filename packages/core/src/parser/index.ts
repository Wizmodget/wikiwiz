/**
 * Locked barrel export surface for `@wikiwiz/core/parser` (see `./types.ts`).
 *
 * The Git vault reader (`packages/core/src/git/**`) consumes only these exports;
 * both halves of `WOS-9` are developed against this exact surface.
 */

export * from "./types.js";
export { parseYamlDocument } from "./yaml.js";
export { parseWorkspaceManifest, serializeWorkspaceManifest } from "./manifest.js";
export {
  parseWikiNode,
  extractNodeTitle,
  extractWikilinks,
  computeContentSha256,
} from "./node.js";
