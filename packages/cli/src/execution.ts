/**
 * Live execution-adapter resolution for the `wikiwiz` metabolism commands (`WOS-20`, `D016`).
 *
 * Respects `.wikiwiz/config.yaml` `planning` settings:
 * - `planning.mode === "knowledge-only"` or `planning.adapter !== "linear"` stays strictly offline
 *   with zero Linear warnings.
 * - Explicit `--no-linear` always stays offline.
 * - When the `linear` adapter is active (or omitted on a legacy pre-`D016` manifest without
 *   `--no-linear`), constructs `LinearExecutionAdapter` from `LINEAR_API_KEY` (never reading
 *   host-specific `~/.dsh/.env`), degrading loudly on stderr when credentials are unavailable.
 */

import { LinearExecutionAdapter, resolveLinearApiKey } from "@wikiwiz/core";
import type { FullExecutionAdapterContract, WorkspacePlanningConfig } from "@wikiwiz/core";

/** Outcome of resolving the optional live execution adapter. */
export interface ExecutionAdapterResolution {
  /** Live adapter, or `null` when offline / knowledge-only / non-Linear / unauthenticated. */
  readonly adapter: FullExecutionAdapterContract | null;
  /**
   * Human-readable explanation when an opted-in live adapter could not be constructed. The
   * command stays offline; callers must surface this on stderr, never on the `--json` stdout
   * document.
   */
  readonly degradedReason: string | null;
}

/** Resolves the optional live adapter without ever performing network I/O. */
export function resolveExecutionAdapter(options: {
  readonly linear: boolean;
  readonly planning?: WorkspacePlanningConfig;
}): ExecutionAdapterResolution {
  if (!options.linear) {
    // Explicit `--no-linear`: proceed fully offline.
    return { adapter: null, degradedReason: null };
  }
  if (options.planning !== undefined) {
    if (options.planning.mode === "knowledge-only") {
      return { adapter: null, degradedReason: null };
    }
    const configuredAdapter = options.planning.adapter?.trim().toLowerCase();
    if (configuredAdapter !== "linear") {
      // Companion tracker is MCP-only or uses another scheme: stay offline silently.
      return { adapter: null, degradedReason: null };
    }
  }
  let apiKey: string;
  try {
    apiKey = resolveLinearApiKey();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      adapter: null,
      degradedReason:
        `Linear execution is enabled but unavailable: ${message} ` +
        "Continuing with offline sources only; pass --no-linear to make this explicit.",
    };
  }
  // Construction is lazy and offline: the live `fetch` transport resolves the key only when a
  // tracker operation actually dispatches.
  return { adapter: new LinearExecutionAdapter({ apiKey }), degradedReason: null };
}
