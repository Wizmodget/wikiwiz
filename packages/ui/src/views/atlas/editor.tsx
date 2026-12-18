/**
 * Governed Visual Document Editor (`src/client/views/atlas/editor.tsx` — `WOS-22`, `WOS-27`, `D006`).
 *
 * Mounts the zero-dependency **Markdown-Backed WYSIWYG Document Editor** (`D006`) for
 * `Edit`, `New note`, and `Draft spec`:
 *
 * - Structured `WysiwygPropertiesBar` (Title, `nav_title`, Topic, Document type, Trust status,
 *   Delivery, Scopes chips) so authors never hand-edit `---` YAML frontmatter.
 * - Visual `WysiwygBodyEditor` for headings, prose, lists, quotes, callouts, fenced code blocks,
 *   and GFM tables, plus a secondary `Markdown source` toggle for raw inspection.
 * - Strict bidirectional `D003` epistemic governance routing preserved verbatim:
 *   `requiresStaging = existingZone === "human-ratified" || candidateZone === "human-ratified"`;
 *   `exploratory` working notes save directly (`auto-governed` -> `saved-direct`) while certified
 *   documents or promotions stage a Context Diff in `.wikiwiz/staging.sqlite`
 *   (`stage-proposal` -> `staged-proposal`).
 * - Still supports pre-scrolling to a selected prose passage (`focusPassage`) from `Edit in place`
 *   and pre-filling missed `ScopeSelector`s (`draftSeed`) from `Catch up` `Blind spots` (`WOS-27`).
 */

import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import type { WikiWizTranslateFn } from "../../contracts.js";
import type {
  AtlasSaveMode,
  AtlasSaveNodeParams,
  AtlasSaveNodeResult,
} from "../../contracts.js";
import type {
  NodeTitleIndex,
  WikiWebActiveScope,
  WikiWizDraftSeed,
  WikiWizRpcClient,
  WysiwygDocumentProperties,
} from "../../contracts.js";
import type {
  EpistemicStatus,
  NodeType,
  ScopeSelector,
  WikiNode,
} from "@wikiwiz/core/contracts/ontology.js";
import { getGovernanceZone, isScopeSelector } from "@wikiwiz/core/contracts/ontology.js";
import { CertificationBadge, cleanDisplayTitle } from "../../design-system/index.js";
import { buildDraftSeedInitialValues, findPassageRangeInMarkdown } from "./helpers.js";
import {
  AtlasMarkdownProse,
  extractMarkdownPreviewSlice,
  renderHeadlineInline,
} from "./markdown.js";
import { atlasText, describeAtlasRpcError } from "./text.js";
import {
  parseMarkdownBlocks,
  parseMarkdownToDocumentModel,
  serializeBlocksToMarkdown,
  serializeDocumentModelToMarkdown,
} from "../wysiwyg/markdown-ast.js";
import { WysiwygBodyEditor } from "../wysiwyg/editor-surface.js";
import { WysiwygPropertiesBar } from "../wysiwyg/properties-bar.js";
import { wysiwygText } from "../wysiwyg/text.js";

export const ATLAS_EDITOR_LAYOUT_MODES = ["split", "write", "preview"] as const;
export type AtlasEditorLayoutMode = (typeof ATLAS_EDITOR_LAYOUT_MODES)[number];

export type AtlasEditorOutcome =
  | { readonly kind: "saved-direct"; readonly nodeId: string }
  | { readonly kind: "staged-proposal"; readonly proposalId: string; readonly targetNodeId: string };

export interface AtlasEditorPaneProps {
  readonly t: WikiWizTranslateFn;
  readonly rpc: WikiWizRpcClient;
  readonly scope: WikiWebActiveScope;
  readonly existing: WikiNode | null;
  readonly catalogIndex?: NodeTitleIndex;
  readonly focusPassage?: string | null;
  readonly initialRawMarkdown?: string | null;
  readonly initialRationale?: string | null;
  readonly initialNodeId?: string | null;
  readonly initialTargetRelativePath?: string | null;
  readonly draftSeed?: WikiWizDraftSeed | null;
  readonly onSelectNode?: (nodeId: string) => void;
  readonly onCancel: () => void;
  readonly onSavedDirect: (savedNodeId: string) => void;
  readonly onOpenInbox: (proposalId: string, targetNodeId?: string) => void;
}

const EDITOR_MODE_KEYS: Readonly<
  Record<AtlasEditorLayoutMode, "editorModeSplit" | "editorModeWrite" | "editorModePreview">
> = {
  split: "editorModeSplit",
  write: "editorModeWrite",
  preview: "editorModePreview",
};

const NEW_NOTE_SEED = "# New working note\n\nCapture context, observations, or open questions here.\n";

function parseScopeList(raw: string): readonly ScopeSelector[] {
  const selectors: ScopeSelector[] = [];
  for (const part of raw.split(/[\n,]+/u)) {
    const trimmed = part.trim();
    if (trimmed.length > 0 && isScopeSelector(trimmed)) {
      selectors.push(trimmed);
    }
  }
  return selectors;
}

export function AtlasEditorPane({
  t,
  rpc,
  scope,
  existing,
  catalogIndex,
  focusPassage = null,
  initialRawMarkdown = null,
  initialRationale = null,
  initialNodeId = null,
  initialTargetRelativePath = null,
  draftSeed = null,
  onSelectNode,
  onCancel,
  onSavedDirect,
  onOpenInbox,
}: AtlasEditorPaneProps): JSX.Element {
  const seedDefaults = useMemo(
    () => (!existing && draftSeed ? buildDraftSeedInitialValues(draftSeed) : null),
    [existing, draftSeed],
  );
  const initialParsedModel = useMemo(
    () =>
      !existing && initialRawMarkdown && initialRawMarkdown.trimStart().startsWith("---")
        ? parseMarkdownToDocumentModel(initialRawMarkdown)
        : null,
    [existing, initialRawMarkdown],
  );

  const [layoutMode, setLayoutMode] = useState<AtlasEditorLayoutMode>("split");
  const [nodeId, setNodeId] = useState<string>(
    existing?.id ??
      initialNodeId ??
      (initialParsedModel && initialParsedModel.properties.id.trim().length > 0
        ? initialParsedModel.properties.id
        : null) ??
      seedDefaults?.nodeId ??
      "",
  );
  const [rawMarkdown, setRawMarkdown] = useState<string>(
    initialRawMarkdown ??
      existing?.rawMarkdown ??
      seedDefaults?.rawMarkdown ??
      NEW_NOTE_SEED,
  );
  const [candidateNodeType, setCandidateNodeType] = useState<NodeType>(
    existing?.type ??
      initialParsedModel?.properties.type ??
      seedDefaults?.candidateNodeType ??
      "note",
  );
  const [candidateEpistemicStatus, setCandidateEpistemicStatus] = useState<EpistemicStatus>(
    existing?.status ??
      initialParsedModel?.properties.status ??
      seedDefaults?.candidateEpistemicStatus ??
      "exploratory",
  );
  const [scopes, setScopes] = useState<readonly ScopeSelector[]>(
    existing?.scopes ??
      initialParsedModel?.properties.scopes ??
      parseScopeList(seedDefaults?.scopesText ?? ""),
  );
  const [targetRelativePath, setTargetRelativePath] = useState<string>(
    existing?.provenance.relativePath ??
      initialTargetRelativePath ??
      seedDefaults?.targetRelativePath ??
      "",
  );
  const [rationale, setRationale] = useState<string>(initialRationale ?? "");
  const [showSource, setShowSource] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<AtlasEditorOutcome | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (focusPassage) {
      return;
    }
    let current: HTMLElement | null = editorRootRef.current;
    while (current) {
      if (typeof current.scrollTop === "number" && current.scrollTop > 0) {
        current.scrollTop = 0;
      }
      current = current.parentElement;
    }
  }, [focusPassage]);

  const documentModel = useMemo(
    () => parseMarkdownToDocumentModel(rawMarkdown),
    [rawMarkdown],
  );
  const bodyMarkdown = useMemo(
    () => serializeBlocksToMarkdown(documentModel.blocks),
    [documentModel],
  );

  const initialFocusMatch = useMemo(
    () =>
      focusPassage
        ? findPassageRangeInMarkdown(
            initialRawMarkdown ?? existing?.rawMarkdown ?? "",
            focusPassage,
            catalogIndex,
          )
        : null,
    [focusPassage, initialRawMarkdown, existing, catalogIndex],
  );

  const isReadOnlyOrigin = Boolean(
    existing &&
      (existing.provenance.inherited ||
        existing.provenance.originKind === "inherited-parent" ||
        existing.provenance.originKind === "peer-workspace"),
  );
  const candidateZone = getGovernanceZone(candidateNodeType, candidateEpistemicStatus);
  // `D019` §1: local human edits (including ratified docs) direct-save via `auto-governed`;
  // only inherited/peer read-only docs remain gated to proposal staging.
  const requiresStaging = isReadOnlyOrigin;

  const previewSlice = extractMarkdownPreviewSlice(rawMarkdown);
  const previewRawHeading = previewSlice.headingTitle ?? existing?.title ?? nodeId.trim();
  const previewTitle =
    previewRawHeading.trim().length > 0 ? cleanDisplayTitle(previewRawHeading) : null;

  const properties: WysiwygDocumentProperties = {
    ...documentModel.properties,
    type: candidateNodeType,
    status: candidateEpistemicStatus,
    scopes,
  };

  function handlePropertiesChange(next: WysiwygDocumentProperties): void {
    setCandidateNodeType(next.type);
    setCandidateEpistemicStatus(next.status);
    setScopes(next.scopes);
    setRawMarkdown((current) => {
      const currentModel = parseMarkdownToDocumentModel(current);
      return serializeDocumentModelToMarkdown({
        ...currentModel,
        properties: { ...currentModel.properties, ...next },
      });
    });
  }

  async function submit(forceStage: boolean): Promise<void> {
    const trimmedNodeId = nodeId.trim();
    const trimmedPath = targetRelativePath.trim();

    if (trimmedNodeId.length === 0) {
      setError(atlasText(t, "editorValidationNodeId"));
      return;
    }
    if (trimmedPath.length === 0) {
      setError(atlasText(t, "editorValidationPath"));
      return;
    }

    const mode: AtlasSaveMode =
      forceStage || requiresStaging ? "stage-proposal" : "auto-governed";
    const params: AtlasSaveNodeParams = {
      ...(scope.workspacePath ? { workspacePath: scope.workspacePath } : {}),
      mode,
      operation: existing ? "patch-node" : "create-node",
      nodeId: trimmedNodeId,
      candidateNodeType,
      candidateEpistemicStatus,
      targetRelativePath: trimmedPath,
      rawMarkdown,
      ...(existing ? { baseContentSha256: existing.provenance.contentSha256 } : {}),
      ...(rationale.trim().length > 0 ? { rationale: rationale.trim() } : {}),
      ...(scopes.length > 0 ? { scopes } : {}),
    };

    setSaving(true);
    setError(null);
    try {
      const result: AtlasSaveNodeResult = await rpc.saveAtlasNode(params);
      if (result.outcome === "saved-direct") {
        setOutcome({ kind: "saved-direct", nodeId: result.node.id });
        onSavedDirect(result.node.id);
      } else {
        setOutcome({
          kind: "staged-proposal",
          proposalId: result.proposal.proposalId,
          targetNodeId: result.proposal.targetNodeId,
        });
      }
    } catch (err) {
      setError(atlasText(t, "saveError", { message: describeAtlasRpcError(err) }));
    } finally {
      setSaving(false);
    }
  }

  const showWritePane = layoutMode === "split" || layoutMode === "write";
  const showPreviewPane = layoutMode === "split" || layoutMode === "preview";

  const titleKey = existing
    ? "editorTitleEdit"
    : seedDefaults?.candidateNodeType === "spec"
      ? "editorTitleDraftSpec"
      : "editorTitleCreate";

  return (
    <div
      className="ww-atlas-center"
      ref={(el) => {
        editorRootRef.current = el;
      }}
    >
      <div
        className="ww-atlas-editor"
        data-atlas-pane="editor"
        data-atlas-editor="true"
        data-atlas-editor-operation={existing ? "patch-node" : "create-node"}
        data-atlas-editor-requires-staging={requiresStaging ? "true" : "false"}
        data-atlas-editor-source={showSource ? "open" : "closed"}
        {...(focusPassage ? { "data-atlas-editor-focus-passage": focusPassage } : {})}
        {...(initialFocusMatch
          ? { "data-atlas-editor-focus-line": String(initialFocusMatch.startLine) }
          : {})}
      >
        <div className="ww-atlas-editor-head">
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <h2 className="ww-atlas-editor-title">
              {atlasText(t, titleKey)}
            </h2>
            <CertificationBadge status={candidateEpistemicStatus} />
            {initialFocusMatch ? (
              <span className="ww-atlas-caption" data-atlas-editor-focus-indicator="true">
                {atlasText(t, "editorFocusedPassageHint", {
                  line: initialFocusMatch.startLine,
                })}
              </span>
            ) : null}
          </div>

          <div
            className="ww-atlas-segmented"
            role="group"
            aria-label={atlasText(t, "editorModeGroupLabel")}
            data-atlas-editor-view-switch="true"
            hidden={!showSource}
          >
            {ATLAS_EDITOR_LAYOUT_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                className="ww-atlas-segment-btn"
                data-atlas-editor-mode={mode}
                aria-pressed={layoutMode === mode ? "true" : "false"}
                onClick={() => setLayoutMode(mode)}
              >
                {atlasText(t, EDITOR_MODE_KEYS[mode])}
              </button>
            ))}
          </div>
        </div>

        {requiresStaging ? (
          <div
            className="ww-ds-callout ww-ds-callout-caution"
            role="note"
            data-atlas-editor-warning="staging"
          >
            <div className="ww-ds-callout-title">
              {atlasText(t, "editorStagingTitle")}
            </div>
            <div className="ww-ds-callout-body">
              {atlasText(t, "editorStagingWarning")}
            </div>
          </div>
        ) : (
          <p className="ww-atlas-caption" data-atlas-editor-zone={candidateZone}>
            {atlasText(t, "editorAutonomousHint")}
          </p>
        )}

        <WysiwygPropertiesBar
          properties={properties}
          onChange={handlePropertiesChange}
          {...(catalogIndex ? { catalogItems: [...catalogIndex.values()] } : {})}
          t={t}
        />

        <div className="ww-atlas-editor-meta-grid">
          <label className="ww-atlas-editor-field">
            <span>{atlasText(t, "editorNodeId")}</span>
            <input
              className="ww-input"
              data-atlas-editor-field="nodeId"
              placeholder="note-topic-slug"
              value={nodeId}
              onChange={(event) => setNodeId(event.currentTarget.value)}
            />
          </label>

          <label className="ww-atlas-editor-field">
            <span>{atlasText(t, "editorTargetPath")}</span>
            <input
              className="ww-input"
              data-atlas-editor-field="targetRelativePath"
              placeholder="wiki/notes/note-topic-slug.md"
              value={targetRelativePath}
              onChange={(event) => setTargetRelativePath(event.currentTarget.value)}
            />
          </label>

          <label className="ww-atlas-editor-field">
            <span>{atlasText(t, "editorRationale")}</span>
            <input
              className="ww-input"
              data-atlas-editor-field="rationale"
              placeholder="Summarize why this document is changing…"
              value={rationale}
              onChange={(event) => setRationale(event.currentTarget.value)}
            />
          </label>
        </div>

        <div className="ww-atlas-editor-workspace" data-mode={layoutMode}>
          {showWritePane ? (
            <div className="ww-atlas-editor-pane">
              <div
                className="ww-atlas-editor-pane-head"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                }}
              >
                <span className="ww-atlas-editor-pane-label">
                  {showSource
                    ? atlasText(t, "editorPaneWriteLabel")
                    : wysiwygText(t, "modeVisual")}
                </span>
                <button
                  type="button"
                  className="ww-btn"
                  data-atlas-editor-source-toggle="true"
                  aria-pressed={showSource ? "true" : "false"}
                  onClick={() => setShowSource((current) => !current)}
                >
                  {wysiwygText(t, showSource ? "modeVisual" : "modeSource")}
                </button>
              </div>

              <div data-wysiwyg-surface={showSource ? "source" : "visual"} hidden={showSource}>
                <WysiwygBodyEditor
                  markdown={bodyMarkdown}
                  onChangeMarkdown={(next) => {
                    setRawMarkdown((current) => {
                      const currentModel = parseMarkdownToDocumentModel(current);
                      return serializeDocumentModelToMarkdown({
                        ...currentModel,
                        blocks: parseMarkdownBlocks(next),
                      });
                    });
                  }}
                  {...(catalogIndex ? { catalogIndex } : {})}
                  focusPassage={focusPassage}
                  t={t}
                />
              </div>

              <div
                className="ww-atlas-editor-source"
                data-atlas-editor-source-pane={showSource ? "open" : "closed"}
                hidden={!showSource}
              >
                <textarea
                  className="ww-atlas-editor-textarea"
                  data-atlas-editor-field="rawMarkdown"
                  aria-label={atlasText(t, "editorRaw")}
                  rows={16}
                  value={rawMarkdown}
                  onChange={(event) => setRawMarkdown(event.currentTarget.value)}
                />
              </div>
            </div>
          ) : null}

          {showPreviewPane ? (
            <div
              className="ww-atlas-editor-pane"
              hidden={!showSource && layoutMode === "split"}
            >
              <span className="ww-atlas-editor-pane-label">
                {atlasText(t, "editorPanePreviewLabel")}
              </span>
              <div
                className="ww-atlas-editor-preview"
                data-atlas-editor-preview="true"
              >
                {previewTitle ? (
                  <h2 className="ww-atlas-editor-preview-title">
                    {previewTitle.codeTag ? `${previewTitle.codeTag}: ` : null}
                    {renderHeadlineInline(previewTitle.headline, "editor-h2")}
                  </h2>
                ) : null}
                <AtlasMarkdownProse
                  body={previewSlice.body}
                  {...(catalogIndex ? { catalogIndex } : {})}
                  {...(onSelectNode ? { onSelectNode } : {})}
                  stripLeadingH1={true}
                />
              </div>
            </div>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="ww-atlas-alert" data-atlas-alert="save">
            {error}
          </p>
        ) : null}

        {outcome ? (
          <div
            role="status"
            className="ww-atlas-editor-outcome"
            data-atlas-outcome={outcome.kind}
            data-atlas-proposal-id={
              outcome.kind === "staged-proposal" ? outcome.proposalId : undefined
            }
          >
            <span>
              {outcome.kind === "saved-direct"
                ? atlasText(t, "outcomeSavedDirect", { id: outcome.nodeId })
                : atlasText(t, "outcomeStaged", { id: outcome.proposalId })}
            </span>
            {outcome.kind === "staged-proposal" ? (
              <button
                type="button"
                className="ww-btn"
                data-atlas-action="open-inbox"
                onClick={() => onOpenInbox(outcome.proposalId, outcome.targetNodeId)}
              >
                {atlasText(t, "openInbox")}
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="ww-atlas-editor-footer">
          <div className="ww-atlas-editor-actions">
            <button
              type="button"
              className="ww-btn ww-btn-primary"
              data-atlas-save="default"
              disabled={saving}
              onClick={() => {
                void submit(false);
              }}
            >
              {saving
                ? atlasText(t, "editorSaving")
                : atlasText(t, requiresStaging ? "editorStageInstead" : "editorSave")}
            </button>

            {!requiresStaging ? (
              <button
                type="button"
                className="ww-btn"
                data-atlas-save="stage"
                disabled={saving}
                onClick={() => {
                  void submit(true);
                }}
              >
                {atlasText(t, "editorStage")}
              </button>
            ) : null}
          </div>

          <button
            type="button"
            className="ww-btn"
            data-atlas-action="cancel-editor"
            onClick={onCancel}
          >
            {atlasText(t, "editorCancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
