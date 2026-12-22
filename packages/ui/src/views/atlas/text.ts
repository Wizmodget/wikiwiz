/**
 * Sentence-Case, Zero-Em-Dash Copy & RPC Failure Mapping for Tactile Reader (`views/atlas/` — `WOS-27`).
 *
 * Strictly obeys `spec-human-ui-and-reading-ergonomics.md` §2.1:
 * - Natural sentence case everywhere (only proper nouns `WikiWiz`, `WizOS`, `Linear`, `Markdown`, `ID` capitalized)
 * - Zero em dashes (`—`) anywhere in UI chrome
 */

import type { WikiWizTranslateFn, WikiWizTranslateParams } from "../../contracts.js";
import { WikiWizRpcClientError } from "../../contracts.js";

export const ATLAS_TEXT = {
  sectionLabel: "Read",
  catalogSearchLabel: "Search documents",
  catalogSearchPlaceholder: "Search titles, decisions, or prose…",
  catalogTypeFilterLabel: "Filter by document type",
  catalogStatusFilterLabel: "Filter by approval status",
  catalogDeliveryFilterLabel: "Filter by delivery status",
  catalogAllTypes: "Type",
  catalogAllStatuses: "Status",
  catalogAllDeliveries: "Delivery",
  catalogResetFilters: "Clear filters",
  catalogFilteredLabel: "Filtered view",
  catalogLoading: "Loading documents…",
  catalogEmpty: "No documents match the current filters.",
  catalogError: "Library unavailable: {message}",
  catalogTotal: "{count} documents",
  scopeModeUnified: "Shared + this project",
  scopeModeWorkspace: "This project",
  scopesHeaderLabel: "Active project scope",
  newNote: "New note",
  editAction: "Edit",
  editDocument: "Edit document",
  readerModeGroupLabel: "Reading mode",
  modeFullArticle: "Full article",
  modeKeyPoints: "Key points",
  modeSource: "Source",
  keyPointJump: "Jump ↵",
  keyPointsEmpty: "No standalone takeaways extracted for this short note.",
  sourceMetaTokens: "~{count} words",
  readerEmptyTitle: "Start your workspace library",
  readerEmptyDesc:
    "No documents are indexed in this scope yet. Create a working note to capture initial context.",
  readerLoadingTitle: "Loading “{title}”…",
  readerLoadingRaw: "Loading document ({id})…",
  readerMissing: "Document not found in the active scope ({id}).",
  readerError: "Unable to load {id}: {message}",
  needsReview: "Needs review",
  inheritedShort: "Shared",
  tocHeading: "On this page",
  tocMinutesLeft: "{count} min left",
  tocNoSections: "Single-section note",
  connectionsCount: "Connections ({count})",
  inspectorTrackedInLinear: "Tracked issue",
  inspectorReferencedIn: "Referenced in",
  peekOpenFull: "Open full →",
  peekClose: "Close",
  peekLoadingSummary: "Loading summary…",
  peekMissingThesis: "Unresolved reference in this project.",
  selectionToolbarLabel: "Text selection actions",
  selectionRewriteSimpler: "✦ Rewrite simpler",
  selectionEditInPlace: "Edit in place",
  selectionCopyQuote: "Copy quote",
  selectionCopiedQuote: "Copied quote",
  rewriteCardTitle: "Simpler wording draft",
  rewriteCardSubtitleRatified:
    "Review the tightened wording below, then suggest an update for human sign-off.",
  rewriteCardSubtitleDraft:
    "Review the tightened wording below before saving or suggesting an update.",
  rewriteLoading: "Simplifying selected passage…",
  rewriteUnavailableNotice:
    "Model synthesis is unavailable right now. Edit the passage directly below or open it in the editor.",
  rewriteOriginalLabel: "Selected passage",
  rewriteCandidateLabel: "Simpler wording",
  rewriteStageProposal: "Suggest update",
  rewriteApplyDirect: "Save simpler wording",
  rewriteOpenEditor: "Open in editor",
  rewriteDismiss: "Dismiss",
  rewriteStagedReceipt: "Suggested simpler wording ({id}) for human sign-off.",
  rewriteSavedReceipt: "Updated working note with simpler wording.",
  editorTitleCreate: "New working note",
  editorTitleDraftSpec: "Draft specification",
  editorTitleEdit: "Edit document",
  editorFocusedPassageHint: "Focused on selected passage (line {line})",
  editorModeGroupLabel: "Editor layout",
  editorModeSplit: "Split",
  editorModeWrite: "Write",
  editorModePreview: "Preview",
  editorPaneWriteLabel: "Markdown source",
  editorPanePreviewLabel: "Live rich preview (68ch)",
  editorNodeId: "Document ID",
  editorNodeType: "Document type",
  editorNodeStatus: "Approval status",
  editorTargetPath: "Project file path",
  editorRaw: "Document Markdown",
  editorRationale: "Change summary or rationale",
  editorRationalePlaceholder: "Short summary of why this changed (optional)…",
  editorBackToArticle: "← Back to article",
  editorScopes: "Applicable scopes (one per line)",
  editorStagingTitle: "Human review required before updating official guidance",
  editorStagingWarning:
    "Changes to approved documents wait in Inbox for human review rather than overwriting official guidance directly.",
  editorAutonomousHint:
    "Working notes save directly to the knowledge base, or can be sent to Inbox for review.",
  editorSave: "Save note",
  editorStageInstead: "Send to Inbox for review",
  editorStage: "Suggest update",
  editorCancel: "Cancel",
  editorSaving: "Saving…",
  editorValidationNodeId: "Document ID is required.",
  editorValidationPath: "Project file path is required.",
  editorValidationScopes: "Invalid scope selector: {selector}",
  outcomeSavedDirect: "Saved directly to the knowledge base ({id}).",
  outcomeStaged: "Sent update {id} to Inbox for review.",
  openInbox: "Review proposal",
  saveError: "Save failed: {message}",
} as const;

export type AtlasTextKey = keyof typeof ATLAS_TEXT;

function formatTemplate(template: string, params?: WikiWizTranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, paramName: string) =>
    paramName in params ? String(params[paramName]) : match,
  );
}

/**
 * Resolves reader copy: prefers an explicit shell translation when present, otherwise uses
 * the local sentence-case English string table.
 */
export function atlasText(
  t: WikiWizTranslateFn | undefined,
  key: AtlasTextKey,
  params?: WikiWizTranslateParams,
): string {
  const translated = typeof t === "function" ? t(key, params) : key;
  const template =
    typeof translated === "string" && translated.length > 0 && translated !== key
      ? translated
      : ATLAS_TEXT[key];
  return formatTemplate(template, params);
}

/**
 * Maps any thrown RPC failure to a single human-readable, shell-crash-proof sentence
 * with zero em dashes.
 */
export function describeAtlasRpcError(err: unknown): string {
  if (err instanceof WikiWizRpcClientError) {
    switch (err.code) {
      case "UNIMPLEMENTED":
        return `WikiWiz background service is offline or starting up (${err.message})`;
      case "NOT_FOUND":
        return `Document not found in the knowledge base (${err.message})`;
      case "GOVERNANCE_VIOLATION":
        return `Action blocked by project review rules: ${err.message}`;
      case "CONFLICT":
        return `This document changed since you opened it; reload and try again (${err.message})`;
      case "VALIDATION_ERROR":
        return `Please check the entered details: ${err.message}`;
      case "BAD_REQUEST":
        return `Could not process this request: ${err.message}`;
      case "UNKNOWN_METHOD":
        return `This action is not supported right now: ${err.message}`;
      case "INTERNAL_ERROR":
        return `Something went wrong while talking to WikiWiz: ${err.message}`;
      default:
        return `Could not complete request: ${err.message}`;
    }
  }
  if (err instanceof Error) {
    return `Something went wrong: ${err.message}`;
  }
  return `Something went wrong: ${String(err)}`;
}
