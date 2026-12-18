/**
 * Markdown-Backed WYSIWYG Document Editor barrel (`D006`, `WOS-38`).
 *
 * - `markdown-ast.ts` — deterministic, lossless Markdown <-> `WysiwygBlock` codec.
 * - `properties-bar.tsx` — structured document properties header (zero raw YAML by default).
 * - `editor-surface.tsx` — `<WysiwygEditor />` / `<WysiwygBodyEditor />` visual authoring surfaces.
 * - `text.ts` / `styles.ts` — sentence-case copy and the zero-dependency editor stylesheet.
 */

export * from "./markdown-ast.js";
export * from "./properties-bar.js";
export * from "./editor-surface.js";
export * from "./text.js";
export * from "./styles.js";
