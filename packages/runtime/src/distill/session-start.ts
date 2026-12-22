/**
 * `SessionStart` tripwire evaluator (`D015`, `WOS-100`).
 *
 * `D015` moved the per-project Turn-1 Tripwire Map off `agent/pre-step` and onto the harness's
 * `SessionStart` hook, so external harnesses (Antigravity, Claude Code, Codex, Cursor) receive the
 * same `<= 250`-token map a DSH session gets. The map is built from the read-only
 * {@link WikiWizTripwireCatalog} (IDs, area groups, counts — never a document body), so injection
 * costs one snapshot read and cannot leak `L2` prose into the first step.
 *
 * Outside a WikiWiz vault the evaluator returns `noop` with zero side effects (`D011` calm
 * brownfield): no manifest is created, no sidecar is opened.
 */

import type { CanonicalVaultRootResolver } from "@wikiwiz/core";

import { buildWikiWizTripwireCatalog } from "../tripwire-catalog.js";
import type { WikiWizTripwireCatalog } from "../tripwire-catalog.js";
import { formatStaticTurn1TripwireMap } from "../prompts.js";
import type { SessionStartHookDecision } from "../contracts.js";
import { HOST_TOOL_READ_MODE, openWorkspaceRuntime, resolveCanonicalWorkspaceRoot } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { hasWikiWizManifest, resolveVaultLocation } from "../vault.js";

/** Locked `D008` ceiling for the SessionStart map (`<= 250` tokens, hard cap `<= 350`). */
export const SESSION_START_TRIPWIRE_MAX_TOKENS = 250 as const;

/** Input to {@link evaluateSessionStartTripwire}. */
export interface SessionStartTripwireInput {
  /** Hook payload working directory (preferred). */
  readonly cwd?: string;
  /** Explicit workspace override (`--workspace`). */
  readonly workspacePath?: string;
  /** Optional locked `D008` canonical-vault resolver. */
  readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  /** Token ceiling for the rendered map (clamped by the formatter to `<= 350`). */
  readonly maxTokens?: number;
  /** Injectable runtime factory (tests); defaults to a `git-ref` runtime. */
  readonly openRuntime?: (workspacePath: string) => WorkspaceRuntime;
}

/** Builds the static tripwire map for one already-read catalog (`<= 250` tokens by default). */
export interface SessionStartTripwireMap {
  readonly kind: "inject";
  readonly workspaceId: string;
  readonly tripwireMarkdown: string;
  readonly tokensUsed: number;
  readonly mapDigest: string;
}

export function formatSessionStartTripwireMap(
  catalog: WikiWizTripwireCatalog,
  maxTokens: number = SESSION_START_TRIPWIRE_MAX_TOKENS,
  workspacePath?: string,
): SessionStartTripwireMap {
  const map = formatStaticTurn1TripwireMap({
    workspaceId: catalog.workspaceId,
    workspaceName: catalog.workspaceName,
    ...(workspacePath !== undefined && workspacePath.trim().length > 0 ? { workspacePath } : {}),
    scopeCounts: [...catalog.scopeCounts],
    totalGuardrailCount: catalog.totalGuardrailCount,
    totalLandmineCount: catalog.totalLandmineCount,
    totalDecisionCount: catalog.totalDecisionCount,
    landmineIds: [...catalog.landmineIds],
    decisionIds: [...catalog.decisionIds],
    governedScopes: [...catalog.governedScopes],
    maxTokens,
  });
  return {
    kind: "inject",
    workspaceId: catalog.workspaceId,
    tripwireMarkdown: map.text,
    tokensUsed: map.tokensUsed,
    mapDigest: map.mapDigest,
  };
}

/**
 * Resolves the canonical WikiWiz vault root for a `SessionStart` hook candidate directory.
 *
 * Checks in-repo canonical resolution first (`D008`), then falls back to `D018` `managed-separate`
 * vaults via `resolveVaultLocation` (verifying `hasWikiWizManifest`). Returns `null` outside any
 * initialized WikiWiz vault so the hook fails open with zero side effects and zero network calls.
 */
function resolveSessionStartVaultRoot(
  candidate: string | undefined,
  resolveCanonicalVaultRoot?: CanonicalVaultRootResolver,
): string | null {
  const canonical = resolveCanonicalWorkspaceRoot(candidate, {
    ...(resolveCanonicalVaultRoot !== undefined ? { resolveCanonicalVaultRoot } : {}),
  });
  if (canonical !== null) {
    return canonical;
  }
  if (typeof candidate !== "string" || candidate.trim().length === 0) {
    return null;
  }
  try {
    const location = resolveVaultLocation(candidate.trim());
    if (location.mode === "managed-separate" && hasWikiWizManifest(location.vaultRoot)) {
      return location.vaultRoot;
    }
  } catch {
    // Best-effort lookup; fail open on unreachable managed vaults.
  }
  return null;
}

/**
 * Resolves the canonical workspace from the hook's `cwd`/`workspacePath` and renders the static
 * tripwire map, or returns `noop` outside a WikiWiz vault.
 *
 * Synchronous: a `SessionStart` hook must inject before the first step, so this never awaits.
 */
export function evaluateSessionStartTripwire(
  input: SessionStartTripwireInput = {},
): SessionStartHookDecision {
  const candidate = input.workspacePath ?? input.cwd;
  const workspacePath = resolveSessionStartVaultRoot(
    candidate,
    input.resolveCanonicalVaultRoot,
  );
  if (workspacePath === null) {
    return { kind: "noop", reason: "outside-wikiwiz-vault" };
  }

  const openRuntime =
    input.openRuntime ??
    ((root: string): WorkspaceRuntime =>
      openWorkspaceRuntime({ workspacePath: root, mode: HOST_TOOL_READ_MODE }));

  let runtime: WorkspaceRuntime | null = null;
  try {
    runtime = openRuntime(workspacePath);
    const prepared = runtime.prepare();
    const catalog = buildWikiWizTripwireCatalog(prepared.snapshot);
    const decision = formatSessionStartTripwireMap(
      catalog,
      input.maxTokens ?? SESSION_START_TRIPWIRE_MAX_TOKENS,
      workspacePath,
    );
    return { ...decision, workspacePath };
  } catch {
    // A missing manifest or an unreadable ref degrades to silence, never a failed session start.
    return { kind: "noop", workspaceId: undefined, reason: "unreadable-vault" };
  } finally {
    try {
      runtime?.close();
    } catch {
      // Disposal must never mask the originating failure.
    }
  }
}
