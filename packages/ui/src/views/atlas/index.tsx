/**
 * Sprint 2 Tactile Reading Room (`src/client/views/atlas/index.tsx` — `D004`, `D005`, `WOS-27`).
 *
 * Composes:
 * 1. Optional Left Chapter Tree (`AtlasCatalogPane`): shown in standalone mode and hidden cleanly
 *    (`hideCatalogPane={true}`) when `WikiWizSpine` (`WOS-26`) is mounted by `WikiWebShell` (`WOS-31`).
 * 2. Center `68ch` Tactile Reader + Slim Sticky Read-Along TOC Spine (`AtlasReaderPane`):
 *    paragraph-anchored `Full article | Key points` switch, `Jump ↵` section highlight,
 *    `[[wikilink]]` Margin Peek card, floating selection action pill, and `renderInlineProposals` slot.
 * 3. Governed Split/Tabbed Editor (`AtlasEditorPane`): preserves bidirectional `D003` governance
 *    routing, pre-scrolling to selected passages (`Edit in place`) and seeding `Blind spots` drafts.
 */

import { type JSX, useEffect, useMemo, useState } from "react";
import type {
  NodeTitleIndex,
  WikiWebAtlasViewProps,
  WikiWizDraftSeed,
} from "../../contracts.js";
import type {
  NodeCatalogItem,
  NodesListParams,
} from "../../contracts.js";
import type { WikiNode } from "@wikiwiz/core/contracts/ontology.js";
import {
  isDeliveryState,
  isEpistemicStatus,
  isNodeType,
} from "@wikiwiz/core/contracts/ontology.js";
import { buildNodeTitleIndex } from "../../design-system/index.js";
import {
  type AtlasCatalogState,
  type AtlasDeliveryFilter,
  type AtlasNodeTypeFilter,
  type AtlasStatusFilter,
  AtlasCatalogPane,
} from "./catalog.js";
import { AtlasEditorPane } from "./editor.js";
import {
  ATLAS_CATALOG_LIMIT,
  buildScopeParams,
  pickDefaultLibraryNode,
} from "./helpers.js";
import {
  AtlasReaderPane,
  type AtlasReaderPaneProps,
  type EditNodeRequestOptions,
} from "./reader.js";
import { mountAtlasStyles } from "./styles.js";
import { atlasText, describeAtlasRpcError } from "./text.js";

export { AtlasReaderPane, type AtlasReaderPaneProps, type EditNodeRequestOptions };

interface AtlasEditorSession {
  readonly existing: WikiNode | null;
  readonly focusPassage?: string;
  readonly initialRawMarkdown?: string;
  readonly initialRationale?: string;
  readonly draftSeed?: WikiWizDraftSeed | null;
}

function mergeCatalogIndex(
  shellIndex: NodeTitleIndex | undefined,
  shellItems: readonly NodeCatalogItem[] | undefined,
  localState: AtlasCatalogState,
): NodeTitleIndex {
  const merged = new Map<string, NodeCatalogItem>();
  if (shellIndex) {
    for (const [id, item] of shellIndex) {
      merged.set(id, item);
    }
  }
  if (shellItems) {
    for (const item of shellItems) {
      merged.set(item.id, item);
    }
  }
  if (localState.status === "ready") {
    for (const item of localState.result.items) {
      merged.set(item.id, item);
    }
  }
  return merged.size > 0 ? merged : buildNodeTitleIndex(undefined);
}

export interface WikiWebAtlasViewInternalProps extends WikiWebAtlasViewProps {
  /** Incremented by the shell after an inline proposal mutation so the reader refreshes prose in place. */
  readonly externalRefreshNonce?: number;
  /** Whether a direct fast Plane B model is active for inline `Simplify` (`D023` §1). Defaults to `true`. */
  readonly planeBAvailable?: boolean;
  /** Optional explicit override for inline `Simplify` visibility (`D023` §1). Defaults to `true`. */
  readonly simplifyAvailable?: boolean;
  /** Optional cross-vault jump handler (`D021` §3; wired from `WikiWebShell` in `WOS-159`). */
  readonly onJumpToWorkspace?: (workspacePath: string, nodeId?: string) => void;
}

export function AtlasView(props: WikiWebAtlasViewInternalProps): JSX.Element {
  const {
    rpc,
    scope,
    t,
    navigation,
    catalogItems,
    catalogIndex,
    selectedNodeId,
    onSelectNode,
    renderInlineProposals,
    hideCatalogPane = false,
    draftSeed = null,
    onDraftSeedConsumed,
    externalRefreshNonce = 0,
    planeBAvailable,
    simplifyAvailable,
    onJumpToWorkspace,
  } = props;

  const [query, setQuery] = useState<string>("");
  const [nodeTypeFilter, setNodeTypeFilter] = useState<AtlasNodeTypeFilter>("all");
  const [statusFilter, setStatusFilter] = useState<AtlasStatusFilter>("all");
  const [deliveryFilter, setDeliveryFilter] = useState<AtlasDeliveryFilter>("all");
  const [catalogState, setCatalogState] = useState<AtlasCatalogState>(() =>
    hideCatalogPane && catalogItems && catalogItems.length > 0
      ? {
          status: "ready",
          result: {
            workspaceId: scope.workspaceSummary?.workspaceId ?? "wikiwiz",
            sourceRef: scope.workspaceSummary?.canonicalRef ?? "refs/heads/main",
            commitSha: scope.workspaceSummary?.commitSha ?? null,
            totalCount: catalogItems.length,
            items: catalogItems,
          },
        }
      : { status: "loading" },
  );
  const [autoSelectedNodeId, setAutoSelectedNodeId] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState<number>(0);
  const [editorSession, setEditorSession] = useState<AtlasEditorSession | null>(() =>
    draftSeed ? { existing: null, draftSeed } : null,
  );
  const [editorSequence, setEditorSequence] = useState<number>(0);

  useEffect(() => mountAtlasStyles(), []);

  // Open pre-seeded governed editor when `draftSeed` arrives from `Catch up` `Blind spots` or `⌘K`
  useEffect(() => {
    if (!draftSeed) {
      return;
    }
    setEditorSequence((previous) => previous + 1);
    setEditorSession({ existing: null, draftSeed });
    onDraftSeedConsumed?.();
  }, [draftSeed, onDraftSeedConsumed]);

  const scopeMode = scope.mode;
  const workspacePath = scope.workspacePath;
  const trimmedQuery = query.trim();

  useEffect(() => {
    setAutoSelectedNodeId(null);
  }, [scopeMode, workspacePath]);

  useEffect(() => {
    if (hideCatalogPane && catalogItems && catalogItems.length > 0 && refreshNonce === 0) {
      setCatalogState({
        status: "ready",
        result: {
          workspaceId: scope.workspaceSummary?.workspaceId ?? "wikiwiz",
          sourceRef: scope.workspaceSummary?.canonicalRef ?? "refs/heads/main",
          commitSha: scope.workspaceSummary?.commitSha ?? null,
          totalCount: catalogItems.length,
          items: catalogItems,
        },
      });
      return;
    }

    let cancelled = false;
    const params: NodesListParams = {
      ...buildScopeParams({
        mode: scopeMode,
        ...(workspacePath ? { workspacePath } : {}),
      }),
      ...(nodeTypeFilter !== "all" ? { types: [nodeTypeFilter] } : {}),
      ...(statusFilter !== "all" ? { statuses: [statusFilter] } : {}),
      ...(deliveryFilter !== "all" ? { deliveries: [deliveryFilter] } : {}),
      ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
      limit: ATLAS_CATALOG_LIMIT,
    };

    setCatalogState({ status: "loading" });
    void (async () => {
      try {
        const result = await rpc.listNodes(params);
        if (!cancelled) {
          setCatalogState({ status: "ready", result });
        }
      } catch (err) {
        if (!cancelled) {
          setCatalogState({ status: "error", message: describeAtlasRpcError(err) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    rpc,
    scopeMode,
    workspacePath,
    nodeTypeFilter,
    statusFilter,
    deliveryFilter,
    trimmedQuery,
    refreshNonce,
    hideCatalogPane,
    catalogItems,
    scope.workspaceSummary,
  ]);

  // Auto-select the workspace's `vision` node (or first active document) when `selectedNodeId`
  // is `null` so `Read` never greets humans with an empty `"Select a node"` box.
  useEffect(() => {
    if (selectedNodeId !== null || autoSelectedNodeId !== null || editorSession !== null) {
      return;
    }
    const sourceItems =
      catalogState.status === "ready"
        ? catalogState.result.items
        : catalogItems && catalogItems.length > 0
          ? catalogItems
          : null;
    if (!sourceItems) {
      return;
    }
    const defaultId = pickDefaultLibraryNode(sourceItems);
    if (defaultId) {
      setAutoSelectedNodeId(defaultId);
      onSelectNode(defaultId);
    }
  }, [
    selectedNodeId,
    autoSelectedNodeId,
    editorSession,
    catalogState,
    catalogItems,
    onSelectNode,
  ]);

  const effectiveCatalogIndex = useMemo(
    () => mergeCatalogIndex(catalogIndex, catalogItems, catalogState),
    [catalogIndex, catalogItems, catalogState],
  );

  const effectiveSelectedNodeId = selectedNodeId ?? autoSelectedNodeId;

  const openEditor = (existing: WikiNode | null, options?: EditNodeRequestOptions): void => {
    setEditorSequence((previous) => previous + 1);
    setEditorSession({
      existing,
      ...(options?.focusPassage !== undefined ? { focusPassage: options.focusPassage } : {}),
      ...(options?.initialRawMarkdown !== undefined
        ? { initialRawMarkdown: options.initialRawMarkdown }
        : {}),
      ...(options?.initialRationale !== undefined
        ? { initialRationale: options.initialRationale }
        : {}),
    });
  };

  const handleSelectFromTreeOrLink = (nodeId: string): void => {
    setEditorSession(null);
    setAutoSelectedNodeId(nodeId);
    onSelectNode(nodeId);
  };

  const handleSavedDirect = (savedNodeId: string): void => {
    setRefreshNonce((previous) => previous + 1);
    if (!effectiveSelectedNodeId) {
      setAutoSelectedNodeId(savedNodeId);
      onSelectNode(savedNodeId);
    }
    void navigation.refreshWorkspaceStatus();
  };

  const handleNodeTypeFilterChange = (value: string): void => {
    setNodeTypeFilter(value === "all" || !isNodeType(value) ? "all" : value);
  };

  const handleStatusFilterChange = (value: string): void => {
    setStatusFilter(value === "all" || !isEpistemicStatus(value) ? "all" : value);
  };

  const handleDeliveryFilterChange = (value: string): void => {
    setDeliveryFilter(value === "all" || !isDeliveryState(value) ? "all" : value);
  };

  const handleResetFilters = (): void => {
    setQuery("");
    setNodeTypeFilter("all");
    setStatusFilter("all");
    setDeliveryFilter("all");
  };

  const isEditing = editorSession !== null;
  const showTocSpine = !isEditing && Boolean(effectiveSelectedNodeId);

  return (
    <section
      className="ww-atlas"
      data-wikiweb-view="atlas"
      aria-label={atlasText(t, "sectionLabel")}
    >
      <div
        className="ww-atlas-layout"
        data-catalog={hideCatalogPane ? "hidden" : "visible"}
        data-spine={showTocSpine ? "visible" : "hidden"}
        data-editing={isEditing ? "true" : "false"}
      >
        {!hideCatalogPane ? (
          <AtlasCatalogPane
            t={t}
            scope={scope}
            state={catalogState}
            selectedNodeId={effectiveSelectedNodeId}
            query={query}
            nodeTypeFilter={nodeTypeFilter}
            statusFilter={statusFilter}
            deliveryFilter={deliveryFilter}
            onQueryChange={setQuery}
            onNodeTypeFilterChange={handleNodeTypeFilterChange}
            onStatusFilterChange={handleStatusFilterChange}
            onDeliveryFilterChange={handleDeliveryFilterChange}
            onResetFilters={handleResetFilters}
            onSelectNode={handleSelectFromTreeOrLink}
            onNewNote={() => openEditor(null)}
          />
        ) : null}

        <AtlasReaderPane
          t={t}
          rpc={rpc}
          scope={scope}
          selectedNodeId={effectiveSelectedNodeId}
          refreshNonce={refreshNonce + externalRefreshNonce}
          catalogIndex={effectiveCatalogIndex}
          hidden={isEditing}
          {...(planeBAvailable !== undefined ? { planeBAvailable } : {})}
          {...(simplifyAvailable !== undefined ? { simplifyAvailable } : {})}
          {...(renderInlineProposals ? { renderInlineProposals } : {})}
          onSelectNode={handleSelectFromTreeOrLink}
          onEditNode={(node, options) => openEditor(node, options)}
          onNewNote={() => openEditor(null)}
          onSavedRewrite={handleSavedDirect}
          {...(onJumpToWorkspace ? { onJumpToWorkspace } : {})}
        />

        {editorSession ? (
          <AtlasEditorPane
            key={`atlas-editor-${editorSequence}`}
            t={t}
            rpc={rpc}
            scope={scope}
            existing={editorSession.existing}
            catalogIndex={effectiveCatalogIndex}
            focusPassage={editorSession.focusPassage ?? null}
            initialRawMarkdown={editorSession.initialRawMarkdown ?? null}
            initialRationale={editorSession.initialRationale ?? null}
            draftSeed={editorSession.draftSeed ?? null}
            onSelectNode={handleSelectFromTreeOrLink}
            onCancel={() => {
              setEditorSession(null);
              if (hideCatalogPane && selectedNodeId === null) {
                navigation.openCatchUp?.();
              }
            }}
            onSavedDirect={handleSavedDirect}
            onOpenInbox={(proposalId, targetNodeId) => {
              setEditorSession(null);
              const resolvedTargetId = targetNodeId ?? editorSession.existing?.id;
              if (navigation.openInlineReview && resolvedTargetId) {
                navigation.openInlineReview(resolvedTargetId, proposalId);
              } else {
                navigation.openInbox(proposalId);
              }
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

export default AtlasView;
