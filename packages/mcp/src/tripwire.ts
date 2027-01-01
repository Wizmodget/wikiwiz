/**
 * Turn-1 Tripwire Map + pull-first protocol prompt (`D007`, `D008`, `D013`).
 *
 * The map is **not** re-implemented here. `@wikiwiz/runtime` owns the one locked extractor
 * (`buildWikiWizTripwireCatalog`) and the one locked `<= 250`-token formatter
 * (`formatStaticTurn1TripwireMap`), so an MCP client sees byte-identical tripwire text to a DSH
 * session on the same vault — the whole point of `D013`'s shared backend.
 *
 * Reads go through `HOST_TOOL_READ_MODE` (`git-ref` + the `D008` dirty primary-vault overlay), so a
 * capture or WYSIWYG save is tripwired before anyone commits it.
 */

import {
  HOST_TOOL_READ_MODE,
  WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
  buildWikiWizTripwireCatalog,
  estimateUtf8Tokens,
  formatStaticTurn1TripwireMap,
  openWorkspaceRuntime,
} from "@wikiwiz/runtime";

/** One live Turn-1 Tripwire Map for a workspace. */
export interface McpTripwireMap {
  /** The rendered `<system-reminder>` map (identical shape to the DSH `agent/pre-step` injection). */
  readonly text: string;
  /** Measured UTF-8 tokens of {@link text} (`<= tokenBudget`). */
  readonly tokensUsed: number;
  /** The ceiling that was applied (locked to the `<= 250` Turn-1 Domain Map budget). */
  readonly tokenBudget: number;
  readonly workspaceId: string;
  readonly workspaceName: string;
}

/**
 * Reads the live Turn-1 Tripwire Map for one canonical vault root.
 *
 * Returns `null` when the workspace is not a readable vault (missing manifest, unborn Git ref, or a
 * Git failure): `initialize` then omits `instructions` instead of failing the handshake.
 */
export function readMcpTripwireMap(workspacePath: string): McpTripwireMap | null {
  if (typeof workspacePath !== "string" || workspacePath.trim().length === 0) {
    return null;
  }
  let runtime = null as ReturnType<typeof openWorkspaceRuntime> | null;
  try {
    runtime = openWorkspaceRuntime({ workspacePath, mode: HOST_TOOL_READ_MODE });
    const snapshot = runtime.readSnapshot();
    const map = formatStaticTurn1TripwireMap({
      ...buildWikiWizTripwireCatalog(snapshot),
      maxTokens: WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
    });
    return {
      text: map.text,
      tokensUsed: map.tokensUsed,
      tokenBudget: map.tokenBudget,
      workspaceId: snapshot.manifest.workspace.id,
      workspaceName: snapshot.manifest.workspace.name,
    };
  } catch {
    return null;
  } finally {
    try {
      runtime?.close();
    } catch {
      // A disposable sidecar release must never mask the read failure above.
    }
  }
}

/**
 * The `wikiwiz-protocol` prompt: the pull-first workflow an MCP client should adopt.
 *
 * Deliberately host-neutral prose (no DSH tool names, no vendor names) so the same prompt works for
 * Claude Code, Cursor, Codex, and Antigravity (`D013`).
 */
export const WIKIWIZ_PROTOCOL_INSTRUCTIONS = [
  "# WikiWiz pull-first protocol",
  "",
  "WikiWiz is this repository's canonical context graph: Markdown nodes on `refs/heads/main` plus",
  "disposable SQLite sidecars under `.wikiwiz/`. Nothing is preloaded. Pull what you need, verify",
  "before you finish, and record what you learn.",
  "",
  "## 1. Search before you ask",
  "",
  "- `wikiwiz_search` — BM25 + scope discovery. Returns dense two-line hits (id, type, status,",
  "  scopes, snippet). Prefer 1-3 precise scopes (`path:`, `domain:`, `surface:`) over broad prose.",
  "- `node_read` — read one hit at `L0` (signature), `L1` (digest), or `L2` (full Markdown). Read",
  "  `L0`/`L1` first; fetch `L2` only for documents you will cite or change.",
  "- `wikiwiz_check` (`include_context: true`) — one bounded multi-node contextual brief alongside governing constraints when the task spans several nodes.",
  "- `graph_impact` — lineage and impact before a refactor or a supersession.",
  "",
  "## 2. Verify before you finish",
  "",
  "- `wikiwiz_check` — resolves every landmine, ratified decision, invariant, killed approach, spec,",
  "  and superseded tombstone governing the paths you plan to touch. Run it before guarded edits or",
  "  a commit, and again after the final edit.",
  "- `status: \"clear\"` means nothing governs those paths yet. `status: \"review-constraints\"` means",
  "  you must confirm each constraint honestly, or escalate.",
  "- Tombstones read `TOMBSTONE: X is superseded by Y`. Never revive superseded guidance.",
  "- Only `active-truth` and `ratified-decision` nodes bind. Exploratory notes never do.",
  "",
  "## 3. Record what you learn",
  "",
  "- `wikiwiz_capture` — the moment a human states a durable ruling, a design insight, or a runtime",
  "  trap. Do not wait for the end of the session.",
  "- `proposals_submit` — an authored Context Diff for human ratification: operation, candidate",
  "  type/status, target path, complete proposed Markdown, and a rationale explaining why it is safe",
  "  and evidenced.",
  "- Staging is not ratification. Never promote content to `active-truth` or `ratified-decision`",
  "  yourself, and never silently mutate human-governed nodes.",
  "",
  "## 4. Resources",
  "",
  "- `wiki://home` — this workspace's governed home story.",
  "- `wiki://node/<id>` — one node's full canonical Markdown.",
  "",
  "Every read resolves canonical `refs/heads/main` plus the primary vault's uncommitted `wiki/`",
  "overlay, so a save or capture is visible before anyone commits it.",
].join("\n");

/** Measured token count of {@link WIKIWIZ_PROTOCOL_INSTRUCTIONS} (diagnostics and tests). */
export function measureProtocolInstructionsTokens(): number {
  return estimateUtf8Tokens(WIKIWIZ_PROTOCOL_INSTRUCTIONS);
}
