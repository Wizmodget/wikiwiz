/**
 * Sentence-case, zero-em-dash copy for the Markdown-Backed WYSIWYG Document Editor (`D006`, `WOS-38`).
 *
 * The editor owns its own dictionary so it stays reusable across `AtlasEditorPane` (`Edit`,
 * `New note`, `Draft spec`) and the inline proposal editor (`<WysiwygBodyEditor />`, `WOS-40`)
 * without editing any other view's `text.ts`. Follows
 * `spec-human-ui-and-reading-ergonomics.md` §2.1: natural sentence case, zero em dashes, and no
 * raw Markdown or YAML vocabulary leaking into human chrome.
 */

import type { WikiWizTranslateFn, WikiWizTranslateParams } from "../../contracts.js";

export const WYSIWYG_TEXT = {
  propertiesLabel: "Document properties",
  propertiesTitle: "Title",
  propertiesTitlePlaceholder: "Untitled document",
  propertiesNavTitle: "Short sidebar title",
  propertiesNavTitlePlaceholder: "Shown in the sidebar",
  propertiesTopic: "Topic folder",
  propertiesTopicPlaceholder: "e.g. DSH plugin & UI",
  propertiesType: "Document type",
  propertiesStatus: "Trust status",
  propertiesDelivery: "Delivery",
  propertiesDeliveryUnset: "Not set",
  propertiesScopes: "Scopes",
  propertiesScopesPlaceholder: "domain:ui-architecture",
  propertiesAddScope: "Add a scope",
  propertiesInvalidScope: "Use a prefix such as domain:ui-architecture or path:packages/core",
  propertiesRemoveScope: "Remove {scope}",
  propertiesEditScopesAsText: "Edit scopes as text",
  propertiesHideScopesText: "Hide scopes text",
  propertiesIdentity: "Document identity",
  propertiesToggleOpen: "Edit properties ▾",
  propertiesToggleClose: "Properties ▴",
  propertiesScopeCountOne: "{count} scope",
  propertiesScopeCountMany: "{count} scopes",
  propertiesAdvanced: "Identity & file path",
  propertiesFilePath: "Project file path",
  propertiesFilePathPlaceholder: "wiki/notes/note-topic-slug.md",
  propertiesNodeIdPlaceholder: "note-topic-slug",
  propertiesNodeId: "Document ID",
  propertiesRationale: "Why this changed",
  propertiesOwners: "Owners",

  modeVisual: "Visual editor",
  modeSource: "Markdown source",

  toolbarLabel: "Formatting",
  formatH2: "H2",
  formatH2Label: "Heading 2",
  formatH3: "H3",
  formatH3Label: "Heading 3",
  formatBold: "Bold",
  formatItalic: "Italic",
  formatCode: "Code",
  formatBulletList: "Bullet list",
  formatOrderedList: "Numbered list",
  formatQuote: "Quote",
  formatCodeBlock: "Code block",
  formatTable: "Table",
  formatLink: "Link",
  formatLinkInsert: "Insert",
  formatLinkHref: "Link address",
  formatLinkHrefPlaceholder: "https://example.com",
  formatLinkText: "Link text",
  formatUndoHeading: "Body text",
  formatDivider: "Divider",
  formatCallout: "Callout",

  blockMenuLabel: "Insert a block",
  blockMenuTitle: "Insert a block",
  blockMenuEmpty: "No blocks match that query.",
  blockText: "Text",
  blockMenuHint: "Type / on an empty line to insert a block",

  wikilinkMenuLabel: "Link to a document",
  wikilinkMenuTitle: "Link to a document",
  wikilinkMenuEmpty: "No documents match that search.",
  wikilinkMenuHint: "Type [[ to link another document",

  blockTextPlaceholder: "Write something, or type / for a block menu",
  documentEmpty: "This document has no body yet. Start typing to add a paragraph.",
  codeLanguageLabel: "Language",
  calloutToneLabel: "Callout tone",
  calloutTitleLabel: "Callout title",

  tableAddRow: "+ Row",
  tableAddColumn: "+ Column",
  tableRemoveRow: "Remove row",
  tableAddRowLabel: "Add a table row",
  tableAddColumnLabel: "Add a table column",
  tableHeaderCell: "Header column {index}",
  tableCell: "Row {row}, column {column}",
  tableEmpty: "Empty table",

  listAddItem: "+ Item",
  listAddItemLabel: "Add a list item",

  blockMoveUp: "Move block up",
  blockMoveDown: "Move block down",
  blockRemove: "Delete block",
  blockFocusHint: "Click to edit",
} as const;

export type WysiwygTextKey = keyof typeof WYSIWYG_TEXT;

function formatTemplate(template: string, params?: WikiWizTranslateParams): string {
  if (params === undefined) {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/gu, (match, key: string) => {
    const value = (params as Readonly<Record<string, unknown>>)[key];
    return value === undefined || value === null ? match : String(value);
  });
}

/** Resolves one editor string through the shell translator, falling back to the bundled copy. */
export function wysiwygText(
  t: WikiWizTranslateFn | undefined,
  key: WysiwygTextKey,
  params?: WikiWizTranslateParams,
): string {
  const translated = typeof t === "function" ? t(key, params) : key;
  const template =
    typeof translated === "string" && translated.length > 0 && translated !== key
      ? translated
      : WYSIWYG_TEXT[key];
  return formatTemplate(template, params);
}
