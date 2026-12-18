/**
 * `prose.simplify` Host handler (`WOS-34`, `D023` §1, `WOS-136`).
 *
 * Backs the reader's floating `✦ Rewrite simpler` action with a real Plane B model call:
 * 1. Enforce Plane B discipline (`D023` §1): inline Simplify runs ONLY when a fast `direct`
 *    model is active (never spawns slow Plane A host-agent CLI subprocesses).
 * 2. Build the locked WOS-33 `buildProseSimplifyPrompt(...)` payload.
 * 3. Stream it through the {@link WikiWizLlmAdapter}.
 * 4. Validate the rewrite with `parseProseSimplifyLlmOutput(...)`, which enforces that every
 *    `[[node-id]]` wikilink in the original passage survived verbatim and strips em dashes.
 *
 * Honest degradation: with no active `direct` Plane B route (or an unusable response) the handler
 * returns `synthesisMode: "unavailable"`, `available: false`, and the resolved `plane` with an
 * explicit `reason`, never invented prose.
 */

import {
  buildProseSimplifyPrompt,
  parseProseSimplifyLlmOutput,
} from "../prompts.js";
import { measureToolPrunerBudget } from "../contracts.js";
import type {
  AiPlaneCapabilities,
  BackgroundAiPlane,
  ProseSimplifyParams,
  ProseSimplifyResult,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { isHostAgentLlmAdapter, type WikiWizLlmAdapter } from "../llm.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

/** Reason reported when `ctx.llm` / Plane B direct model is absent or advertises no provider route. */
export const PROSE_SIMPLIFY_OFFLINE_REASON =
  "No fast direct model is active for inline Simplify; configure a local model, API key, or host built-in LLM." as const;

/** Reason reported when a route exists but produced no usable rewrite. */
export const PROSE_SIMPLIFY_EMPTY_REASON =
  "The Host model returned no usable rewrite for this passage." as const;

export interface ProseSimplifyOptions {
  readonly plane?: BackgroundAiPlane;
  readonly capabilities?: AiPlaneCapabilities;
}

/**
 * Resolves honest Plane B availability for inline `Simplify` (`D023` §1).
 */
export function getSimplifyPlaneAvailability(
  llm: WikiWizLlmAdapter | undefined,
  options: ProseSimplifyOptions = {},
): { readonly plane: BackgroundAiPlane; readonly available: boolean } {
  const configuredPlaneB = options.capabilities?.planeB ?? options.plane;
  if (
    configuredPlaneB !== undefined &&
    configuredPlaneB !== "direct"
  ) {
    return { plane: configuredPlaneB, available: false };
  }
  if (llm === undefined || !llm.isAvailable() || isHostAgentLlmAdapter(llm)) {
    return {
      plane: configuredPlaneB === "direct" || configuredPlaneB === undefined ? "rules-only" : configuredPlaneB,
      available: false,
    };
  }
  return { plane: "direct", available: true };
}

function finalizeProseSimplify(
  provisional: Omit<ProseSimplifyResult, "prunerBudget">,
): ProseSimplifyResult {
  const result: ProseSimplifyResult = {
    ...provisional,
    prunerBudget: measureToolPrunerBudget(""),
  };
  return {
    ...result,
    prunerBudget: measureToolPrunerBudget(JSON.stringify(result)),
  };
}

function resolvePassage(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError("prose.simplify requires a non-empty `passage` string.", {
      passage: value,
    });
  }
  return value.trim();
}

export async function proseSimplify(
  runtime: WorkspaceRuntime,
  params: ProseSimplifyParams,
  signal: AbortSignal | undefined,
  llm: WikiWizLlmAdapter | undefined,
  options: ProseSimplifyOptions = {},
): Promise<ProseSimplifyResult> {
  assertNotAborted(signal);
  const passage = resolvePassage(params.passage);

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const workspaceId = prepared.snapshot.manifest.workspace.id;

  const nodeTitle =
    typeof params.nodeTitle === "string" && params.nodeTitle.trim().length > 0
      ? params.nodeTitle.trim()
      : undefined;

  const availability = getSimplifyPlaneAvailability(llm, options);

  const unavailable = (
    reason: string,
    plane: BackgroundAiPlane = availability.plane,
  ): ProseSimplifyResult =>
    finalizeProseSimplify({
      workspaceId,
      originalPassage: passage,
      simplifiedPassage: passage,
      synthesisMode: "unavailable",
      plane,
      available: false,
      reason,
    });

  if (!availability.available || llm === undefined) {
    return unavailable(options.capabilities?.reason ?? PROSE_SIMPLIFY_OFFLINE_REASON);
  }

  const prompt = buildProseSimplifyPrompt({
    passage,
    ...(nodeTitle !== undefined ? { nodeTitle } : {}),
    ...(params.nodeType !== undefined ? { nodeType: params.nodeType } : {}),
  });

  const raw = await llm.complete(prompt, {
    ...(signal !== undefined ? { signal } : {}),
  });
  assertNotAborted(signal);

  if (raw === null) {
    return unavailable(PROSE_SIMPLIFY_EMPTY_REASON, "direct");
  }

  const simplified = parseProseSimplifyLlmOutput(raw, passage);
  if (simplified === null) {
    return unavailable(PROSE_SIMPLIFY_EMPTY_REASON, "direct");
  }

  return finalizeProseSimplify({
    workspaceId,
    originalPassage: passage,
    simplifiedPassage: simplified,
    synthesisMode: "llm",
    plane: "direct",
    available: true,
  });
}
