/**
 * Deterministic Markdown rendering for `context.compile` packs (`WOS-11`).
 *
 * The rendered payload is the ready-to-inject prompt fragment: an ordered sequence of
 * epistemic sections, each carrying an explicit authority heading so an agent can never
 * confuse `D003` unratified exploratory context with human-ratified truth. Section bodies are
 * exactly the pre-rendered `CompiledNodeEntry.renderedContent` strings (or tombstone lines),
 * so the payload is a pure function of the structured pack.
 */

import type { ContextPackSectionId } from "../contracts/compiler.js";

/**
 * Locked section headings. They double as the `ContextPackSection.heading` values so the
 * rendered Markdown and the structured sections can never drift apart.
 */
export const CONTEXT_PACK_SECTION_HEADINGS: Readonly<Record<ContextPackSectionId, string>> = {
  "supersession-tombstones": "## Supersession Tombstones",
  "ratified-guardrails-and-truth": "## Human-Ratified Guardrails & Truth",
  "causal-lineage-context": "## Causal Lineage Context",
  "unratified-exploratory-notes":
    "## Unratified Exploratory Notes — NOT HUMAN-RATIFIED (D003 Compiler Isolation)",
  "workspace-l0-map": "## Workspace L0 Map (navigation only)",
};

/** One section of rendered content, in pack order. */
export interface RenderedSectionInput {
  readonly id: ContextPackSectionId;
  /** Pre-rendered body blocks; an empty list omits the section entirely. */
  readonly contents: readonly string[];
}

/**
 * Renders the pack Markdown. Tombstone lines are single-line facts and each occupies its own
 * line; node entries are multi-line documents separated by blank lines. Empty sections are
 * omitted so an empty pack renders as the empty string.
 */
export function renderContextPackMarkdown(
  sections: readonly RenderedSectionInput[],
): string {
  const blocks: string[] = [];
  for (const section of sections) {
    if (section.contents.length === 0) {
      continue;
    }
    const heading = CONTEXT_PACK_SECTION_HEADINGS[section.id];
    const separator = section.id === "supersession-tombstones" ? "\n" : "\n\n";
    blocks.push(`${heading}${separator}${section.contents.join(separator)}`);
  }
  return blocks.join("\n\n");
}
