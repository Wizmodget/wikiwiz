/**
 * Safe Provenance Chip Rendering & URI Allow-List (`WOS-151`).
 *
 * Extracted from the retired right-hand inspection pane so inline drafts can
 * render provenance links inside a quiet collapsible `Sources (N)` disclosure.
 */

import type { JSX } from "react";
import type {
  NodeTitleIndex,
  ProvenanceRef,
  WikiWebNavigationActions,
} from "../../contracts.js";
import {
  formatProvenanceChipLabel,
  isBenignStaticProvenanceRef,
  wikiNodeIdFromProvenanceUri,
} from "./labels.js";
import type { InboxTranslateFn } from "./messages.js";

export { wikiNodeIdFromProvenanceUri };

/**
 * Allow-list of provenance URI schemes. Staged proposals are agent-authored data, so an
 * unvalidated `href` would let a hostile producer smuggle `javascript:`/`data:` script into
 * the human ratification surface. Unknown or unsafe schemes render as inert text instead of
 * a clickable anchor.
 */
export const ALLOWED_PROVENANCE_SCHEMES: ReadonlySet<string> = new Set([
  "linear",
  "github",
  "jira",
  "wizwork",
  "git",
  "dsh",
  "wiki",
  "wikiwiz",
  "https",
  "http",
]);

export function isSafeProvenanceUri(uri: string): boolean {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):/u.exec(uri);
  if (match === null) {
    return false;
  }
  return ALLOWED_PROVENANCE_SCHEMES.has((match[1] as string).toLowerCase());
}

export interface ProvenanceRefListProps {
  readonly refs: readonly ProvenanceRef[];
  readonly catalogIndex?: NodeTitleIndex;
  readonly t: InboxTranslateFn;
  readonly navigation?: WikiWebNavigationActions;
  readonly onOpenNode?: (nodeId: string) => void;
}

export function ProvenanceRefList({
  refs,
  catalogIndex,
  t,
  navigation,
  onOpenNode,
}: ProvenanceRefListProps): JSX.Element {
  return (
    <ul className="ww-inbox-provenance" data-inbox-provenance="true">
      {refs.map((ref, index) => {
        const safe = isSafeProvenanceUri(ref.uri);
        const nodeId =
          ref.kind === "wiki-node" || /^(?:wiki|wikiwiz):\/\//iu.test(ref.uri)
            ? wikiNodeIdFromProvenanceUri(ref.uri)
            : null;
        const tooltip =
          ref.excerpt ?? t("provenanceLinkTitle", { kind: ref.kind, uri: ref.uri });
        const humanLabel = formatProvenanceChipLabel(ref, catalogIndex, t);

        return (
          <li key={`${ref.uri}-${index}`}>
            {safe ? (
              <a
                className={
                  nodeId !== null
                    ? "ww-inbox-provenance-chip ww-inbox-provenance-wiki"
                    : "ww-inbox-provenance-chip"
                }
                href={ref.uri}
                target={nodeId === null ? "_blank" : undefined}
                rel="noopener noreferrer"
                data-provenance-kind={ref.kind}
                data-provenance-uri={ref.uri}
                {...(nodeId !== null ? { "data-provenance-wiki-node": nodeId } : {})}
                title={tooltip}
                onClick={(event) => {
                  if (nodeId !== null) {
                    event.preventDefault();
                    if (onOpenNode) {
                      onOpenNode(nodeId);
                    } else {
                      navigation?.openAtlas(nodeId);
                    }
                  }
                }}
              >
                {humanLabel}
              </a>
            ) : isBenignStaticProvenanceRef(ref) ? (
              <span
                className={
                  ref.kind === "file-path"
                    ? "ww-inbox-provenance-static ww-inbox-code"
                    : "ww-inbox-provenance-static"
                }
                data-provenance-kind={ref.kind}
                data-provenance-uri={ref.uri}
                data-provenance-static="true"
                title={tooltip}
              >
                {humanLabel}
              </span>
            ) : (
              <span
                className="ww-inbox-provenance-unsafe"
                data-provenance-kind={ref.kind}
                data-provenance-uri={ref.uri}
                data-provenance-unsafe="true"
                title={tooltip}
              >
                {ref.uri}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
