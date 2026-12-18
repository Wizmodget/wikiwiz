/**
 * Hook-side view of the durable guardrail coverage row (`D012`, `D013`, `WOS-92`).
 *
 * `wikiwiz_check` / `node_read` execute inside the **MCP server process** (or the DSH host), while
 * `wikiwiz hook pre-tool-use` is a **separate short-lived subprocess** that the external harness
 * spawns before every mutation. `D012` forbids in-memory session maps as the bridge, so both sides
 * meet in `.wikiwiz/telemetry.sqlite` under `guardrail_coverage:<workspaceId>:<sessionId>`.
 *
 * `@wikiwiz/mcp` resolves that seam by mirroring every coverage write onto
 * `session:active` (`WIKIWIZ_MCP_ACTIVE_SESSION_KEY`), the workspace-level "most recently active
 * MCP session" slot. This module adds the consumer half:
 *
 * 1. **Reads merge the ledger's own key with `session:active`.** A hook that Claude Code spawns with
 *    a per-chat `session_id` has no way to learn the id the MCP client picked for itself, so the
 *    coverage that unlocks its guarded edit necessarily lives in the workspace-level slot.
 * 2. **Pending post-edit verification is read from `session:active` only.** The MCP process is the
 *    only process that can run `wikiwiz_check`, and a passing post-edit check *replaces* the pending
 *    list; taking the union with a hook-local key would resurrect edits that were already verified.
 * 3. **Writes fan out to both keys**, exactly like the MCP server's mirror, so a sibling leader of
 *    either key observes the hook's pending governed edits before a `git commit`.
 *
 * Upserts merge additively per field (`guardrail-coverage-upserts-merge-additively-except-p`), so a
 * mirrored write never erases a sibling process's checks.
 */

import type { SessionGuardrailCoverageRecord } from "@wikiwiz/core";

import { createWorkspaceSessionCoverageStore } from "@wikiwiz/runtime/telemetry.js";
import type {
  SessionGuardrailCoveragePatch,
  SessionGuardrailCoverageStore,
} from "@wikiwiz/runtime/telemetry.js";

/**
 * Ledger session id whose key is the workspace-level active slot (`session:active`).
 *
 * Kept as a local constant (rather than importing `@wikiwiz/mcp`) because the hook path is
 * latency-sensitive: the MCP barrel drags in the whole server, and `wikiwiz hook pre-tool-use`
 * must stay inside its cold-subprocess budget. `hook.test.ts` asserts this equals
 * `WIKIWIZ_MCP_ACTIVE_SESSION_KEY` so the seam can never drift silently.
 */
export const HOOK_ACTIVE_SESSION_ID = "active" as const;

/** Ledger key of the workspace-level active slot (`session:active`). */
export const HOOK_ACTIVE_SESSION_KEY = `session:${HOOK_ACTIVE_SESSION_ID}` as const;

function unionOf<T extends string>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
): readonly T[] {
  const values: T[] = [];
  const seen = new Set<string>();
  for (const candidate of [...(left ?? []), ...(right ?? [])]) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    values.push(candidate);
  }
  return values;
}

/**
 * Merges the hook's own coverage row with the workspace-level active row.
 *
 * Additive fields union so a check recorded by either process counts; `pendingEditPaths` is taken
 * from the active row because that is the authoritative post-edit gate (see the module header).
 */
export function mergeHookCoverage(
  own: SessionGuardrailCoverageRecord | null,
  active: SessionGuardrailCoverageRecord | null,
  sessionKey: string,
): SessionGuardrailCoverageRecord | null {
  if (own === null && active === null) {
    return null;
  }
  const authority = active ?? own;
  if (authority === null) {
    return null;
  }
  const pendingEditPaths = active?.pendingEditPaths ?? own?.pendingEditPaths ?? [];
  return {
    workspaceId: authority.workspaceId,
    sessionId: own?.sessionId ?? active?.sessionId ?? sessionKey,
    coveredPaths: unionOf(own?.coveredPaths, active?.coveredPaths),
    coveredScopes: unionOf(own?.coveredScopes, active?.coveredScopes),
    postEditClean: pendingEditPaths.length === 0,
    horizonRuleRead:
      (own?.horizonRuleRead ?? false) || (active?.horizonRuleRead ?? false),
    inspectedNodeIds: unionOf(own?.inspectedNodeIds, active?.inspectedNodeIds),
    pendingEditPaths,
    updatedAt: authority.updatedAt,
  };
}

/**
 * Opens the coverage store a hook subprocess records and reads coverage through.
 *
 * `ownSessionKey` is the ledger key the hook resolved for its payload (`session:<id>`, or
 * {@link HOOK_ACTIVE_SESSION_KEY} when the harness supplied no identity).
 */
export function createHookCoverageStore(
  workspacePath: string,
  ownSessionKey: string,
): SessionGuardrailCoverageStore {
  let inner: SessionGuardrailCoverageStore | undefined;
  const ensureInner = (): SessionGuardrailCoverageStore => {
    if (inner === undefined) {
      inner = createWorkspaceSessionCoverageStore(workspacePath);
    }
    return inner;
  };
  const isActive = ownSessionKey === HOOK_ACTIVE_SESSION_KEY;
  return {
    readCoverage(sessionKey: string): SessionGuardrailCoverageRecord | null {
      const store = ensureInner();
      const own = store.readCoverage(sessionKey);
      if (isActive) {
        return mergeHookCoverage(own, own, sessionKey);
      }
      const active = store.readCoverage(HOOK_ACTIVE_SESSION_KEY);
      return mergeHookCoverage(own, active, sessionKey);
    },
    writeCoverage(sessionKey: string, patch: SessionGuardrailCoveragePatch): void {
      const store = ensureInner();
      store.writeCoverage(sessionKey, patch);
      if (sessionKey !== HOOK_ACTIVE_SESSION_KEY) {
        store.writeCoverage(HOOK_ACTIVE_SESSION_KEY, patch);
      }
    },
    close(): void {
      inner?.close();
    },
  };
}
