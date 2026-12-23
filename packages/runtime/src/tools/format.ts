/**
 * Pruner-safe rendering helpers for the six model-facing WikiWiz tools (`D007`, `D013`, `WOS-203`).
 *
 * Every mainstream harness prunes oversized tool results before the next model turn (a 8,192-char
 * threshold is the widest common default — `landmine-dsh-web-presets-and-tool-result-pruner`).
 * Pruning silently replaces the *middle* of an oversized result, which would silently delete
 * WikiWiz guardrails. Everything a tool returns as text therefore flows through
 * {@link truncateForPruner} (default ceiling `8,000` chars, comfortably below `8,192`), and every
 * render is defensively re-checked with {@link assertWithinPrunerBudget} before it leaves the
 * process.
 *
 * The helpers are intentionally dependency-free (no `node:*`, no `@wikiwiz/core` imports) so this
 * module stays trivially importable from every tool factory.
 */

import {
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  measureToolPrunerBudget,
} from "../contracts.js";
import type { WikiWizToolTextBlock, ToolPrunerBudgetReport } from "../contracts.js";
import { internalError, validationError } from "../errors.js";

/** Result of a pruner-aware truncation pass. */
export interface TruncateForPrunerResult {
  /** Text guaranteed to be `<= maxChars` characters long. */
  readonly text: string;
  /** `true` when `text` is a cut-down prefix of the original input. */
  readonly truncated: boolean;
  /** Length of the original (untruncated) input. */
  readonly originalChars: number;
  /** Length of {@link text} (`<= maxChars`). */
  readonly renderedChars: number;
}

/**
 * Explicit, human-readable truncation marker. It names the DSH pruner ceiling so a model reading
 * a cut-down result knows *why* content is missing instead of assuming the underlying node is
 * empty (`landmine-dsh-web-presets-and-tool-result-pruner`).
 */
function truncationMarker(renderedChars: number): string {
  return `\n\n…[WikiWiz truncated output at ${renderedChars} chars to stay below the ${WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS}-character DSH tool-result pruner ceiling]`;
}

function surrogateSafePrefix(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  const prefix = text.slice(0, maxChars);
  if (prefix.length === 0) {
    return prefix;
  }
  const lastCodeUnit = prefix.charCodeAt(prefix.length - 1);
  // Never split a UTF-16 surrogate pair: the high surrogate would render as a replacement char.
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    return prefix.slice(0, -1);
  }
  return prefix;
}

/**
 * Truncates `text` so the returned `text` is guaranteed `<= maxChars` characters.
 *
 * The cut keeps a deterministic prefix and appends an explicit marker that names the `8,192`
 * character DSH pruner ceiling. When `maxChars` is smaller than the marker itself, the marker is
 * itself bounded (never exceeding `maxChars`), so the length guarantee always holds.
 */
export function truncateForPruner(
  text: string,
  maxChars: number = WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
): TruncateForPrunerResult {
  if (typeof text !== "string") {
    throw validationError("truncateForPruner expects a string");
  }
  const limit = Number.isFinite(maxChars) && maxChars >= 1 ? Math.floor(maxChars) : 0;
  if (limit === 0) {
    throw validationError("truncateForPruner requires maxChars >= 1");
  }
  const originalChars = text.length;
  if (originalChars <= limit) {
    return { text, truncated: false, originalChars, renderedChars: originalChars };
  }

  const marker = truncationMarker(limit);
  const headBudget = Math.max(0, limit - marker.length);
  let rendered = surrogateSafePrefix(text, headBudget) + marker;
  if (rendered.length > limit) {
    // Marker alone does not fit (pathological tiny budgets): bound the marker itself.
    const compactMarker = `\n…[truncated: DSH pruner ceiling ${WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS} chars]`;
    rendered = surrogateSafePrefix(
      surrogateSafePrefix(text, Math.max(0, limit - compactMarker.length)) + compactMarker,
      limit,
    );
  }
  return {
    text: rendered,
    truncated: true,
    originalChars,
    renderedChars: rendered.length,
  };
}

/**
 * Defensive pre-flight assertion against the real `8,192`-character pruner ceiling.
 *
 * Tool `output.render` implementations must return text below
 * `WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS` (`8,000`). If a future edit ever lets a render escape
 * that budget, this throws loudly instead of shipping output the pruner would silently mangle.
 */
export function assertWithinPrunerBudget(
  text: string,
  label = "WikiWiz tool render",
): ToolPrunerBudgetReport {
  const report = measureToolPrunerBudget(text);
  if (report.exceedsThreshold) {
    throw internalError(
      `${label} rendered ${report.renderedChars} characters, exceeding the ${report.thresholdChars}-character DSH tool-result pruner ceiling.`,
      {
        renderedChars: report.renderedChars,
        thresholdChars: report.thresholdChars,
        headChars: report.headChars,
        tailChars: report.tailChars,
      },
    );
  }
  return report;
}

/** Wraps already-pruner-safe text in the DSH `"text"` content block shape. */
export function renderTextBlocks(text: string): readonly WikiWizToolTextBlock[] {
  return [{ type: "text", text }];
}

/** Compacts `text` to a single line for Markdown bullet/field rendering. */
export function inlineText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Recursively canonicalizes a JSON-compatible value: object keys are lexicographically sorted
 * (arrays keep caller order) so repeated renderings are byte-identical across processes.
 */
function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const item = source[key];
      if (item === undefined) {
        continue;
      }
      sorted[key] = canonicalizeJsonValue(item);
    }
    return sorted;
  }
  return value;
}

/** Deterministic (key-sorted) pretty JSON used for structured detail blocks. */
export function stableJsonStringify(value: unknown, indent = 2): string {
  return JSON.stringify(canonicalizeJsonValue(value), null, indent);
}

/** Deterministic (key-sorted) single-line JSON used for compact inline metadata. */
export function compactJson(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value));
}

/** Deterministic Markdown bullet list; returns `emptyText` when there are no items. */
export function bulletList(items: readonly string[], emptyText = "- (none)"): string {
  return items.length === 0 ? emptyText : items.map((item) => `- ${item}`).join("\n");
}

/** Joins non-empty Markdown sections with a blank line, skipping `undefined`/empty sections. */
export function joinSections(
  sections: readonly (string | undefined | null | false)[],
  separator = "\n\n",
): string {
  return sections
    .filter((section): section is string => typeof section === "string" && section.length > 0)
    .join(separator);
}

/** One deterministic Markdown bullet for a typed graph edge (`source --verb--> target`). */
export function formatGraphEdge(edge: {
  readonly sourceId: string;
  readonly verb: string;
  readonly targetId: string;
  readonly isExternalUri: boolean;
}): string {
  return `${edge.sourceId} --${edge.verb}--> ${edge.targetId}${edge.isExternalUri ? " (external)" : ""}`;
}
