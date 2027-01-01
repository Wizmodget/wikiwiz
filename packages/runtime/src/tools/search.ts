/**
 * `wikiwiz_search` model-facing Host tool (`D007` / `WOS-46`).
 *
 * Pull-first discovery: an agent that knows roughly what it needs searches first instead of
 * asking the Host to preload anything. The tool is deliberately tiny on the wire:
 *
 * 1. **BM25 over canonical truth** — `IndexStore.searchFts` (SQLite FTS5 `bm25(nodes_fts)`),
 *    rebuilt from the `refs/heads/main` snapshot on every call (`D001`), never a drifted checkout.
 * 2. **Scope filter** — optional `path:` / `domain:` / `surface:` selectors are matched
 *    bidirectionally as globs against each node's declared scopes (`matchNodeScopes`), so
 *    `path:packages/core/**` finds a landmine scoped to a single compiler file and vice versa.
 * 3. **Ultra-dense hits** — every hit renders as at most two lines
 *    (`formatWikiWizSearchHitLines`): the ID, type/status, scopes, and a one-line snippet. A full
 *    result costs roughly 100 tokens, so an agent can afford to search before every `node_read`.
 *
 * The result never carries an `L2` body. That is `node_read`'s job, at the tier the agent picks.
 */

import {
  resolveCrossVaultProvenance,
  resolveDirectionalVaultSnapshot,
  type CrossVaultProvenanceLookup,
} from "@wikiwiz/core/compiler/compiler.js";
import { matchNodeScopes, parseScopeSelectors } from "@wikiwiz/core/compiler/scope-matching.js";
import { openIndexStoreInMemory } from "@wikiwiz/core";
import type { FtsSearchHit, NodeType, SearchTombstoneNotice, WikiNode } from "@wikiwiz/core";

import { defineWikiWizTool } from "./define-tool.js";
import type { WikiWizToolCallContext } from "../contracts.js";
import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS } from "../contracts.js";
import {
  NODE_TYPES,
  WIKIWIZ_SEARCH_DEFAULT_LIMIT,
  WIKIWIZ_SEARCH_MAX_LIMIT,
  WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_SEARCH_TOOL_PARAMETERS,
  formatWikiWizSearchHitLines,
} from "../contracts.js";
import type { WikiWizSearchHit, WikiWizSearchToolArgs, WikiWizSearchToolOutput } from "../contracts.js";
import { assertNotAborted, resolveToolWorkspacePath } from "../runtime.js";
import {
  asArgsRecord,
  readOptionalBoolean,
  readOptionalInteger,
  readOptionalString,
  readOptionalStringArray,
  readRequiredString,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";

/** Tool name registered on the Host `ctx.tools` plane. */
export const WIKIWIZ_SEARCH_TOOL_NAME = "wikiwiz_search" as const;

/** How many candidate FTS rows to scan before the scope filter narrows them to `limit`. */
const FTS_OVERFETCH_MULTIPLIER = 4 as const;

/** Hard ceiling on the FTS scan so a broad query can never stall a step. */
const FTS_OVERFETCH_MAX = WIKIWIZ_SEARCH_MAX_LIMIT * FTS_OVERFETCH_MULTIPLIER;

/**
 * Collapses a node body into one plain-English line for the second row of a hit.
 *
 * Strips fenced code, inline backticks, wikilink brackets, headings, and emphasis so the snippet
 * reads as prose rather than Markdown source (`playbook-human-writing-and-new-hire-clarity`).
 */
export function summarizeNodeBody(body: string, maxChars = 180): string {
  const lines = body.replace(/```[\s\S]*?```/gu, " ").split(/\r?\n/u);
  // Drop the leading H1: it repeats the node title, which the hit already renders.
  const firstContentIndex = lines.findIndex((line) => line.trim().length > 0);
  if (firstContentIndex >= 0 && /^\s*#\s+/u.test(lines[firstContentIndex]!)) {
    lines.splice(firstContentIndex, 1);
  }
  const stripped = lines
    .join(" ")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/\[\[([^\]]+)\]\]/gu, "$1")
    .replace(/^\s*#{1,6}\s+/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/[*_~>]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (stripped.length === 0) {
    return "";
  }
  const firstSentence =
    /^(.+?(?:[.!?।॥؟](?=\s|$)|[。！？]))/u.exec(stripped)?.[1] ?? stripped;
  const clipped =
    firstSentence.length > maxChars ? firstSentence.slice(0, maxChars).trimEnd() : firstSentence;
  return /[.!?。！？।॥؟…]$/u.test(clipped) ? clipped : `${clipped}…`;
}

/**
 * Builds one `WikiWizSearchHit` from a canonical node plus its BM25 score, optional snippet,
 * and `D021` directional cross-vault provenance.
 */
function toSearchHit(
  node: WikiNode,
  score: number,
  snippet: string | undefined,
  provenanceLookup?: CrossVaultProvenanceLookup,
): WikiWizSearchHit {
  const cleanSnippet = snippet?.replace(/\s+/gu, " ").trim() ?? "";
  const provenance =
    provenanceLookup !== undefined
      ? resolveCrossVaultProvenance(node, provenanceLookup)
      : {
          owningWorkspaceId: node.provenance.originWorkspaceId ?? node.provenance.workspaceId,
          ...(node.provenance.originWorkspaceName !== undefined
            ? { owningWorkspaceName: node.provenance.originWorkspaceName }
            : {}),
          isLocal: !node.provenance.inherited,
        };
  return {
    nodeId: node.id,
    title: node.title,
    ...(node.navTitle !== undefined ? { navTitle: node.navTitle } : {}),
    type: node.type,
    status: node.status,
    ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
    scopes: node.scopes,
    summary: cleanSnippet.length > 0 ? cleanSnippet : summarizeNodeBody(node.body),
    score: Number.isFinite(score) ? Math.round(score * 10_000) / 10_000 : 0,
    ...provenance,
  };
}

function formatConnectedSearchHitLines(hit: WikiWizSearchHit): string {
  const base = formatWikiWizSearchHitLines(hit);
  const ownerLabel = hit.owningWorkspaceName ?? hit.owningWorkspaceId ?? "connected project";
  const jumpCoord = hit.owningWorkspacePath
    ? ` · workspace_path: ${hit.owningWorkspacePath}`
    : "";
  const [firstLine, ...rest] = base.split("\n");
  const taggedFirst = `${firstLine} · [${ownerLabel} ↗${jumpCoord}]`;
  return rest.length > 0 ? [taggedFirst, ...rest].join("\n") : taggedFirst;
}

/** Deterministic, pruner-safe rendering for the whole search response. */
export function renderSearchOutput(input: {
  readonly query: string;
  readonly totalHits: number;
  readonly hits: readonly WikiWizSearchHit[];
  readonly commitSha: string | null;
  readonly tombstones?: readonly SearchTombstoneNotice[];
}): string {
  const header = `# wikiwiz_search: ${input.query}\n${input.totalHits} hit(s) on refs/heads/main${input.commitSha === null ? "" : ` @ ${input.commitSha.slice(0, 7)}`}`;
  const tombstoneSection =
    input.tombstones !== undefined && input.tombstones.length > 0
      ? `## Superseded (never revive)\n${input.tombstones.map((entry) => `- ${entry.notice}`).join("\n")}`
      : null;
  if (input.totalHits === 0) {
    const sections = [
      header,
      ...(tombstoneSection !== null ? [tombstoneSection] : []),
      "No canonical document matched. Broaden the query, drop `scopes`/`types` filters, or call `node_read` with an ID you already know.",
    ];
    return truncateForPruner(
      joinSections(sections),
      WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
    ).text;
  }
  const localHits = input.hits.filter((hit) => hit.isLocal !== false);
  const connectedHits = input.hits.filter((hit) => hit.isLocal === false);
  if (connectedHits.length === 0) {
    const lines = input.hits.map((hit) => formatWikiWizSearchHitLines(hit));
    const sections = [
      header,
      lines.join("\n"),
      ...(tombstoneSection !== null ? [tombstoneSection] : []),
      'Next: `node_read({ node_id, resolution: "L1" })` for the digest of any hit.',
    ];
    return truncateForPruner(
      joinSections(sections),
      WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
    ).text;
  }

  const sections: string[] = [header];
  if (localHits.length > 0) {
    sections.push(localHits.map((hit) => formatWikiWizSearchHitLines(hit)).join("\n"));
  }
  sections.push(
    `## From connected projects\n${connectedHits.map(formatConnectedSearchHitLines).join("\n")}`,
  );
  if (tombstoneSection !== null) {
    sections.push(tombstoneSection);
  }
  sections.push(
    'Next: `node_read({ node_id, resolution: "L1" })` for the digest, or pass `workspace_path` to open in the owning project.',
  );
  return truncateForPruner(
    joinSections(sections),
    WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  ).text;
}

/**
 * Creates the `wikiwiz_search` tool definition bound to the shared Host tool dependencies.
 */
export function createWikiWizSearchTool(deps: HostToolDependencies) {
  return defineWikiWizTool<WikiWizSearchToolArgs, WikiWizSearchToolOutput>({
    name: WIKIWIZ_SEARCH_TOOL_NAME,
    description:
      "Fast BM25 + scope search across canonical WikiWiz docs on refs/heads/main. " +
      "Returns ultra-dense hits (ID, type, status, scopes, one-line snippet) in roughly 100 tokens " +
      "so you can discover the right document before calling node_read. Never returns full bodies.",
    parameters: WIKIWIZ_SEARCH_TOOL_PARAMETERS,
    output: {
      schema: WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA,
      render: (_args: WikiWizSearchToolArgs, value: WikiWizSearchToolOutput) =>
        renderTextBlocks(value.renderedText),
    },
    isConcurrencySafe: () => true,
    execute: async (args: WikiWizSearchToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const record = asArgsRecord(args, WIKIWIZ_SEARCH_TOOL_NAME);
      const query = readRequiredString(record, "query", `${WIKIWIZ_SEARCH_TOOL_NAME}.query`);
      const scopeFilters = readOptionalStringArray(
        record,
        "scopes",
        `${WIKIWIZ_SEARCH_TOOL_NAME}.scopes`,
      );
      const typeFilters = readOptionalStringArray(
        record,
        "types",
        `${WIKIWIZ_SEARCH_TOOL_NAME}.types`,
      );
      const limit =
        readOptionalInteger(
          record,
          "limit",
          `${WIKIWIZ_SEARCH_TOOL_NAME}.limit`,
          1,
          WIKIWIZ_SEARCH_MAX_LIMIT,
        ) ?? WIKIWIZ_SEARCH_DEFAULT_LIMIT;
      const includeRetired =
        readOptionalBoolean(
          record,
          "include_retired",
          `${WIKIWIZ_SEARCH_TOOL_NAME}.include_retired`,
        ) ?? false;
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(record, "workspace_path", `${WIKIWIZ_SEARCH_TOOL_NAME}.workspace_path`),
      );
      assertNotAborted(context.signal);

      const allowedTypes: readonly NodeType[] | undefined =
        typeFilters !== undefined && typeFilters.length > 0
          ? (typeFilters.filter((value) => (NODE_TYPES as readonly string[]).includes(value)) as readonly NodeType[])
          : undefined;
      const callerScopes = scopeFilters !== undefined ? parseScopeSelectors(scopeFilters) : [];

      const runtime = deps.openRuntime(workspacePath);
      try {
        const prepared = runtime.prepare(context.signal);
        assertNotAborted(context.signal);
        const directional = resolveDirectionalVaultSnapshot({
          snapshot: prepared.snapshot,
          includeInherited: true,
          mode: runtime.mode,
          overlayDirtyPrimaryWorktree: runtime.overlayDirtyPrimaryWorktree,
        });
        const snapshot = directional.snapshot;
        const nodesById = new Map<string, WikiNode>();
        for (const node of snapshot.nodes) {
          nodesById.set(node.id, node);
        }

        const needsEphemeralIndex = directional.changed;
        const searchIndex = needsEphemeralIndex ? openIndexStoreInMemory() : prepared.indexStore;
        let ftsHits: readonly FtsSearchHit[];
        let tombstones: readonly SearchTombstoneNotice[];
        try {
          if (needsEphemeralIndex) {
            searchIndex.rebuildFromSnapshot(snapshot);
          }
          const ftsQuery = {
            queryText: query,
            limit: FTS_OVERFETCH_MAX,
            includeRetired,
            ...(allowedTypes !== undefined ? { allowedTypes } : {}),
          };
          ftsHits =
            allowedTypes !== undefined && allowedTypes.length === 0
              ? []
              : searchIndex.searchFts(ftsQuery);
          tombstones =
            allowedTypes !== undefined && allowedTypes.length === 0
              ? []
              : searchIndex.searchTombstones(ftsQuery);
        } finally {
          if (needsEphemeralIndex) {
            searchIndex.close();
          }
        }

        const collected: WikiWizSearchHit[] = [];
        const collectedIds = new Set<string>();
        for (const ftsHit of ftsHits) {
          const node = nodesById.get(ftsHit.nodeId);
          if (node === undefined) {
            continue;
          }
          if (callerScopes.length > 0 && matchNodeScopes(callerScopes, node.scopes).length === 0) {
            continue;
          }
          collectedIds.add(node.id);
          collected.push(
            toSearchHit(
              node,
              ftsHit.lexicalScore,
              ftsHit.snippet,
              directional.provenanceLookup,
            ),
          );
        }

        // Surface active successors referenced by supersession tombstones so agents never
        // revive retired guidance even when the successor used different phrasing.
        for (const tombstone of tombstones) {
          if (collectedIds.has(tombstone.supersededByNodeId)) {
            continue;
          }
          const successor = nodesById.get(tombstone.supersededByNodeId);
          if (
            successor === undefined ||
            successor.status === "archived" ||
            successor.status === "superseded"
          ) {
            continue;
          }
          if (allowedTypes !== undefined && !allowedTypes.includes(successor.type)) {
            continue;
          }
          if (
            callerScopes.length > 0 &&
            matchNodeScopes(callerScopes, successor.scopes).length === 0
          ) {
            continue;
          }
          collectedIds.add(successor.id);
          collected.push(
            toSearchHit(successor, 0.0001, undefined, directional.provenanceLookup),
          );
        }

        // Preserve composite authority/BM25/hub order within each partition while always keeping
        // local hits ahead of connected 1-hop hits (`D021` §3).
        const localHits = collected.filter((hit) => hit.isLocal !== false);
        const connectedHits = collected.filter((hit) => hit.isLocal === false);
        const hits = [...localHits, ...connectedHits].slice(0, limit);

        const renderedText = renderSearchOutput({
          query,
          totalHits: hits.length,
          hits,
          commitSha: snapshot.commitSha,
          ...(tombstones.length > 0 ? { tombstones } : {}),
        });
        assertWithinPrunerBudget(renderedText, `${WIKIWIZ_SEARCH_TOOL_NAME} render`);

        return {
          workspaceId: snapshot.manifest.workspace.id,
          sourceRef: snapshot.sourceRef,
          commitSha: snapshot.commitSha,
          query,
          totalHits: hits.length,
          hits,
          ...(tombstones.length > 0 ? { tombstones } : {}),
          renderedText,
        };
      } finally {
        runtime.close();
      }
    },
  });
}
