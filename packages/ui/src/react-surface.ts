/**
 * Aggregated React Surface for `@wikiwiz/ui` (`packages/ui/src/react-surface.ts`, `D013`).
 *
 * The convenience entry for any harness that renders the shared workspace UI. It imports `react`, so
 * it is intentionally **not** reachable from the root `@wikiwiz/ui` barrel — see `./index.ts` for why
 * the root entry must stay renderer-free (`WOS-86`'s bundler gate asserts zero external modules).
 *
 * - DSH browser client (`wikiwiz-dsh-plugin`, `WOS-89`) imports `WikiWebShell` from here.
 * - Code-OSS Webviews (`@wikiwiz/vscode`, `WOS-92`) import `mountStandaloneWikiWeb` from
 *   `@wikiwiz/ui/standalone-dom`, which renders this exact tree through the bundled reconciler.
 */

export * from "./shell/index.js";
export * from "./design-system/index.js";

export { AtlasView, AtlasReaderPane } from "./views/atlas/index.js";
export type {
  AtlasReaderPaneProps,
  EditNodeRequestOptions,
} from "./views/atlas/index.js";
export { AtlasCatalogPane } from "./views/atlas/catalog.js";
export { AtlasEditorPane } from "./views/atlas/editor.js";
export type {
  AtlasEditorPaneProps,
  AtlasEditorOutcome,
} from "./views/atlas/editor.js";

export { WikiWizSpine } from "./views/catchup/spine.js";
export * from "./views/catchup/model.js";
export { CmdkPalette } from "./views/cmdk/index.js";

export {
  InlineDocumentProposals,
  InboxView,
  WIKIWEB_INBOX_REVIEWER,
} from "./views/inbox/index.js";
export type { InboxActionsProps } from "./views/inbox/index.js";

export { LineageView } from "./views/lineage/index.js";
export { HomeView } from "./views/primer/index.js";
export { resolvePrimerUnreadCount } from "./views/primer/index.js";

export { WysiwygBodyEditor, WysiwygEditor } from "./views/wysiwyg/index.js";
export {
  parseMarkdownToDocumentModel,
  serializeDocumentModelToMarkdown,
} from "./views/wysiwyg/index.js";
