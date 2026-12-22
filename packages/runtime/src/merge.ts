/**
 * Shared 3-way Frontmatter + Section + Append/Paragraph-Level Markdown Merger
 * (`D018` §5 + `D007` Sprint 18 amendment, `WOS-191`).
 *
 * Reused by both:
 * - `D018` Git sync (`packages/runtime/src/service/storage.ts`)
 * - `D007` Inbox proposal auto-rebasing & atomic merge review (`packages/runtime/src/service/proposals.ts`)
 *
 * Invariants:
 * - Never emits Git conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`)
 *   (`sync_never_writes_git_conflict_markers: true`).
 * - Always preserves single-sided frontmatter changes (`nav_title`, `topic`, `delivery`, etc.)
 *   and 3-way set-merges `scopes` and `links`.
 * - Composes independent append-only paragraphs/bullets inside the same section as
 *   `[base, currentAdded, proposedAdded]`.
 * - Produces a deterministic non-destructive `keepBothMarkdown` candidate on true overlaps.
 */

import {
  isProposalAdditiveStructuredPatch,
  parseYamlDocument,
} from "@wikiwiz/core";
import type {
  MarkdownConflictSection,
  ProposalAdditiveStructuredPatch,
  ProposalStructuredPatch,
  ThreeWayMarkdownMergeInput,
  ThreeWayMarkdownMergeResult,
} from "@wikiwiz/core";

export type { MarkdownConflictSection, ThreeWayMarkdownMergeInput, ThreeWayMarkdownMergeResult };

/** Alias matching `storage.ts` naming so Git sync and proposal auto-rebase share one contract. */
export type ThreeWayMergeResult = ThreeWayMarkdownMergeResult;

interface ParsedMarkdownSection {
  readonly key: string;
  readonly heading: string;
  readonly text: string;
}

interface ParsedMarkdownParts {
  readonly frontmatterRaw: string | null;
  readonly bodySections: readonly ParsedMarkdownSection[];
}

export interface FrontmatterMergeResult {
  readonly conflict: boolean;
  readonly frontmatterRaw: string | null;
  readonly conflictingKeys: readonly string[];
}

function splitMarkdownForMerge(rawMarkdown: string): ParsedMarkdownParts {
  const normalized = rawMarkdown.replace(/\r\n/gu, "\n");
  let frontmatterRaw: string | null = null;
  let body = normalized;
  if (normalized.startsWith("---\n")) {
    const closeIdx = normalized.indexOf("\n---\n", 4);
    if (closeIdx !== -1) {
      frontmatterRaw = normalized.slice(4, closeIdx);
      body = normalized.slice(closeIdx + 5);
    } else if (normalized.endsWith("\n---")) {
      frontmatterRaw = normalized.slice(4, normalized.length - 4);
      body = "";
    }
  }

  const lines = body.split("\n");
  const sections: ParsedMarkdownSection[] = [];
  const occurrence = new Map<string, number>();
  let currentHeading = "";
  let currentKey = "__preamble__";
  let buffer: string[] = [];

  const flush = (): void => {
    const text = buffer.join("\n").replace(/^\n+|\n+$/gu, "");
    if (currentKey !== "__preamble__" || text.length > 0) {
      sections.push({ key: currentKey, heading: currentHeading, text });
    }
  };

  for (const line of lines) {
    if (/^#{1,6}\s+\S/u.test(line)) {
      flush();
      const baseKey = line.trim();
      const count = (occurrence.get(baseKey) ?? 0) + 1;
      occurrence.set(baseKey, count);
      currentHeading = baseKey;
      currentKey = count === 1 ? baseKey : `${baseKey}#${count}`;
      buffer = [];
    } else {
      buffer.push(line);
    }
  }
  flush();

  return { frontmatterRaw, bodySections: sections };
}

function mergeStringSet3Way(
  baseList: readonly string[],
  oursList: readonly string[],
  theirsList: readonly string[],
): readonly string[] {
  const baseSet = new Set(baseList);
  const oursSet = new Set(oursList);
  const theirsSet = new Set(theirsList);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const item of [...oursList, ...theirsList]) {
    if (seen.has(item)) {
      continue;
    }
    const deletedByOurs = baseSet.has(item) && !oursSet.has(item);
    const deletedByTheirs = baseSet.has(item) && !theirsSet.has(item);
    if (deletedByOurs || deletedByTheirs) {
      continue;
    }
    seen.add(item);
    merged.push(item);
  }
  return merged;
}

/**
 * Deterministic 3-way YAML frontmatter merge preserving single-sided changes
 * (`nav_title`, `topic`, `delivery`, `status`, etc.) and set-merging `scopes` & `links`.
 */
export function mergeFrontmatter3Way(
  baseRaw: string | null,
  oursRaw: string | null,
  theirsRaw: string | null,
): FrontmatterMergeResult {
  if (oursRaw === theirsRaw) {
    return { conflict: false, frontmatterRaw: oursRaw, conflictingKeys: [] };
  }
  if (oursRaw === baseRaw) {
    return { conflict: false, frontmatterRaw: theirsRaw, conflictingKeys: [] };
  }
  if (theirsRaw === baseRaw) {
    return { conflict: false, frontmatterRaw: oursRaw, conflictingKeys: [] };
  }
  if (oursRaw === null || theirsRaw === null) {
    return {
      conflict: true,
      frontmatterRaw: oursRaw ?? theirsRaw,
      conflictingKeys: ["(frontmatter)"],
    };
  }

  const baseDoc = baseRaw !== null ? parseYamlDocument(baseRaw).value : {};
  const oursDoc = parseYamlDocument(oursRaw).value;
  const theirsDoc = parseYamlDocument(theirsRaw).value;

  const allKeys = [
    ...new Set([...Object.keys(baseDoc), ...Object.keys(oursDoc), ...Object.keys(theirsDoc)]),
  ];
  const mergedMap: Record<string, unknown> = {};
  const conflictingKeys: string[] = [];

  for (const key of allKeys) {
    const bVal = baseDoc[key];
    const oVal = oursDoc[key];
    const tVal = theirsDoc[key];
    if (JSON.stringify(oVal) === JSON.stringify(tVal)) {
      if (oVal !== undefined) mergedMap[key] = oVal;
      continue;
    }
    if (JSON.stringify(oVal) === JSON.stringify(bVal)) {
      if (tVal !== undefined) mergedMap[key] = tVal;
      continue;
    }
    if (JSON.stringify(tVal) === JSON.stringify(bVal)) {
      if (oVal !== undefined) mergedMap[key] = oVal;
      continue;
    }

    if (key === "scopes") {
      const bArr = Array.isArray(bVal) ? bVal.map(String) : [];
      const oArr = Array.isArray(oVal) ? oVal.map(String) : [];
      const tArr = Array.isArray(tVal) ? tVal.map(String) : [];
      mergedMap[key] = mergeStringSet3Way(bArr, oArr, tArr);
      continue;
    }
    if (
      key === "links" &&
      typeof oVal === "object" &&
      oVal !== null &&
      typeof tVal === "object" &&
      tVal !== null
    ) {
      const bLinks = (typeof bVal === "object" && bVal !== null ? bVal : {}) as Record<
        string,
        unknown
      >;
      const oLinks = oVal as Record<string, unknown>;
      const tLinks = tVal as Record<string, unknown>;
      const verbs = [
        ...new Set([...Object.keys(bLinks), ...Object.keys(oLinks), ...Object.keys(tLinks)]),
      ];
      const mergedLinks: Record<string, readonly string[]> = {};
      for (const verb of verbs) {
        const bV = Array.isArray(bLinks[verb]) ? (bLinks[verb] as unknown[]).map(String) : [];
        const oV = Array.isArray(oLinks[verb]) ? (oLinks[verb] as unknown[]).map(String) : [];
        const tV = Array.isArray(tLinks[verb]) ? (tLinks[verb] as unknown[]).map(String) : [];
        const mV = mergeStringSet3Way(bV, oV, tV);
        if (mV.length > 0) {
          mergedLinks[verb] = mV;
        }
      }
      mergedMap[key] = mergedLinks;
      continue;
    }

    conflictingKeys.push(key);
    if (oVal !== undefined) {
      mergedMap[key] = oVal;
    }
  }

  if (conflictingKeys.length > 0) {
    return { conflict: true, frontmatterRaw: oursRaw, conflictingKeys };
  }

  const lines: string[] = [];
  for (const [key, val] of Object.entries(mergedMap)) {
    if (Array.isArray(val)) {
      if (key === "owners") {
        lines.push(`${key}: [${val.map((v) => String(v)).join(", ")}]`);
      } else {
        lines.push(`${key}:`);
        for (const item of val) {
          lines.push(`  - ${String(item)}`);
        }
      }
    } else if (typeof val === "object" && val !== null) {
      lines.push(`${key}:`);
      for (const [subKey, subVal] of Object.entries(val as Record<string, unknown>)) {
        if (Array.isArray(subVal)) {
          lines.push(`  ${subKey}:`);
          for (const item of subVal) {
            lines.push(`    - ${String(item)}`);
          }
        } else {
          lines.push(`  ${subKey}: ${String(subVal)}`);
        }
      }
    } else {
      lines.push(`${key}: ${String(val)}`);
    }
  }
  return { conflict: false, frontmatterRaw: lines.join("\n"), conflictingKeys: [] };
}

function isListItemLine(line: string): boolean {
  return /^(?:[-*+]|\d+\.)\s+/u.test(line.trim());
}

function isAllListItems(text: string): boolean {
  const nonEmpty = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return nonEmpty.length > 0 && nonEmpty.every(isListItemLine);
}

function lastNonEmptyLine(text: string): string {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim() ?? "";
    if (line.length > 0) {
      return line;
    }
  }
  return "";
}

function joinAppendedText(existing: string, addition: string): string {
  const cleanExisting = existing.replace(/\s+$/u, "");
  const cleanAddition = addition.replace(/^\n+|\s+$/gu, "");
  if (cleanExisting.length === 0) {
    return cleanAddition;
  }
  if (cleanAddition.length === 0) {
    return cleanExisting;
  }
  const sep =
    isListItemLine(lastNonEmptyLine(cleanExisting)) && isAllListItems(cleanAddition)
      ? "\n"
      : "\n\n";
  return `${cleanExisting}${sep}${cleanAddition}`;
}

function sliceStrictAppend(fullText: string, baseText: string): string | null {
  const normFull = fullText.replace(/\r\n/gu, "\n").replace(/\s+$/u, "");
  const normBase = baseText.replace(/\r\n/gu, "\n").replace(/\s+$/u, "");
  if (normBase.length === 0) {
    return normFull.length > 0 ? normFull : "";
  }
  if (!normFull.startsWith(normBase)) {
    return null;
  }
  if (normFull.length === normBase.length) {
    return "";
  }
  const nextChar = normFull[normBase.length];
  if (nextChar !== "\n") {
    // Do not treat mid-line/mid-word extension as an independent append.
    return null;
  }
  return normFull.slice(normBase.length).replace(/^\n+/u, "");
}

function splitParagraphBlocks(text: string): readonly string[] {
  const normalized = text.replace(/\r\n/gu, "\n").trim();
  if (normalized.length === 0) {
    return [];
  }
  return normalized
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

/**
 * Attempts an append- or paragraph-level 3-way merge inside a single section where both
 * `oursText` and `theirsText` strictly preserved `baseText` and appended independent content.
 *
 * Returns the composed text when clean, or `null` when edits overlap and require resolution.
 */
function tryAppendOnlySectionMerge(
  baseText: string,
  oursText: string,
  theirsText: string,
): string | null {
  const oursAdded = sliceStrictAppend(oursText, baseText);
  const theirsAdded = sliceStrictAppend(theirsText, baseText);
  if (oursAdded !== null && theirsAdded !== null) {
    if (oursAdded === theirsAdded) {
      return oursText;
    }
    if (oursAdded.length === 0) {
      return theirsText;
    }
    if (theirsAdded.length === 0) {
      return oursText;
    }
    // Check for duplicate appended bullet/paragraph lines (e.g., identical lines added in both).
    const baseAndOurs = joinAppendedText(baseText, oursAdded);
    const oursBlocks = new Set(splitParagraphBlocks(oursAdded));
    const theirsBlocks = splitParagraphBlocks(theirsAdded);
    const uniqueTheirsBlocks = theirsBlocks.filter((block) => !oursBlocks.has(block));
    if (uniqueTheirsBlocks.length === 0) {
      return baseAndOurs;
    }
    // Line-level dedupe when both additions are bullet lists.
    if (isAllListItems(oursAdded) && isAllListItems(theirsAdded)) {
      const oursLines = new Set(
        oursAdded
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0),
      );
      const uniqueLines = theirsAdded
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0 && !oursLines.has(l.trim()));
      if (uniqueLines.length === 0) {
        return baseAndOurs;
      }
      return joinAppendedText(baseAndOurs, uniqueLines.join("\n"));
    }
    return joinAppendedText(baseAndOurs, uniqueTheirsBlocks.join("\n\n"));
  }

  // Fallback: paragraph-block prefix match handles whitespace-only differences between blocks.
  const baseBlocks = splitParagraphBlocks(baseText);
  const oursBlocks = splitParagraphBlocks(oursText);
  const theirsBlocks = splitParagraphBlocks(theirsText);
  if (
    baseBlocks.length > 0 &&
    oursBlocks.length >= baseBlocks.length &&
    theirsBlocks.length >= baseBlocks.length &&
    baseBlocks.every((block, idx) => oursBlocks[idx] === block && theirsBlocks[idx] === block)
  ) {
    const oursTail = oursBlocks.slice(baseBlocks.length);
    const theirsTail = theirsBlocks.slice(baseBlocks.length);
    const oursTailSet = new Set(oursTail);
    const uniqueTheirsTail = theirsTail.filter((block) => !oursTailSet.has(block));
    if (oursTail.length > 0 && theirsTail.length > 0) {
      return [...baseBlocks, ...oursTail, ...uniqueTheirsTail].join("\n\n");
    }
  }

  return null;
}

function normalizeHeadingMatch(raw: string): string {
  return raw.trim().replace(/^#+\s+/u, "").replace(/\s+/gu, " ").toLowerCase();
}

function ensureHeadingPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (/^#{1,6}\s+\S/u.test(trimmed)) {
    return trimmed;
  }
  return `## ${trimmed}`;
}

function assembleMarkdown(fm: string | null, blocks: readonly string[]): string {
  const body = blocks.join("\n\n");
  if (fm !== null) {
    return body.length > 0 ? `---\n${fm}\n---\n\n${body}\n` : `---\n${fm}\n---\n`;
  }
  return body.length > 0 ? `${body}\n` : "";
}

function renderSection(heading: string, text: string | null): string | null {
  if (text === null) return null;
  return heading.length > 0 ? (text.length > 0 ? `${heading}\n\n${text}` : heading) : text;
}

function buildKeepBothSectionText(oursText: string, theirsText: string): string {
  const cleanOurs = oursText.trim();
  const cleanTheirs = theirsText.trim();
  if (cleanOurs.length === 0) return cleanTheirs;
  if (cleanTheirs.length === 0) return cleanOurs;
  if (cleanOurs === cleanTheirs) return cleanOurs;
  if (cleanOurs.includes(cleanTheirs)) return cleanOurs;
  if (cleanTheirs.includes(cleanOurs)) return cleanTheirs;
  return joinAppendedText(cleanOurs, cleanTheirs);
}

function mergeAddedScopesIntoFrontmatter(
  frontmatterRaw: string | null,
  addedScopes: readonly string[] | undefined,
): string | null {
  if (frontmatterRaw === null || !addedScopes || addedScopes.length === 0) {
    return frontmatterRaw;
  }
  const doc = parseYamlDocument(frontmatterRaw).value;
  const existing = Array.isArray(doc.scopes) ? doc.scopes.map(String) : [];
  const toAdd = addedScopes.filter((scope) => !existing.includes(scope));
  if (toAdd.length === 0) {
    return frontmatterRaw;
  }
  const lines = frontmatterRaw.split("\n");
  const scopesIdx = lines.findIndex((line) => /^scopes\s*:/u.test(line));
  if (scopesIdx !== -1) {
    // Find end of scopes block
    let insertAt = scopesIdx + 1;
    while (insertAt < lines.length && /^\s+-\s+/u.test(lines[insertAt] ?? "")) {
      insertAt += 1;
    }
    const inserted = toAdd.map((scope) => `  - ${scope}`);
    lines.splice(insertAt, 0, ...inserted);
    return lines.join("\n");
  }
  lines.push("scopes:");
  for (const scope of toAdd) {
    lines.push(`  - ${scope}`);
  }
  return lines.join("\n");
}

function applyAdditiveStructuredPatchOntoHead(
  currentMarkdown: string,
  patch: ProposalAdditiveStructuredPatch,
): ThreeWayMarkdownMergeResult {
  const currentParts = splitMarkdownForMerge(currentMarkdown);
  const sectionBody = patch.sectionBody.trim();
  const nextFrontmatter = mergeAddedScopesIntoFrontmatter(
    currentParts.frontmatterRaw,
    patch.addedScopes,
  );
  const sections = [...currentParts.bodySections];

  const targetHeadingRaw =
    patch.mode === "append-to-section"
      ? (patch.targetSectionHeading ?? patch.heading)
      : patch.heading;
  const targetMatchKey =
    typeof targetHeadingRaw === "string" && targetHeadingRaw.trim().length > 0
      ? normalizeHeadingMatch(targetHeadingRaw)
      : null;

  let autoMergedSectionCount = 0;

  if (patch.mode === "append-document-end" || targetMatchKey === null) {
    const lastIdx = sections.length - 1;
    if (lastIdx >= 0 && sections[lastIdx]!.text.includes(sectionBody)) {
      const blocks = sections
        .map((s) => renderSection(s.heading, s.text))
        .filter((b): b is string => b !== null);
      return {
        clean: true,
        mergedMarkdown: assembleMarkdown(nextFrontmatter, blocks),
        theirsPreferredMarkdown: assembleMarkdown(nextFrontmatter, blocks),
        conflictingSections: [],
        autoMergedSectionCount: 0,
        frontmatterConflict: false,
      };
    }
    if (lastIdx >= 0) {
      const prev = sections[lastIdx]!;
      sections[lastIdx] = {
        ...prev,
        text: joinAppendedText(prev.text, sectionBody),
      };
    } else {
      sections.push({ key: "__preamble__", heading: "", text: sectionBody });
    }
    autoMergedSectionCount = 1;
  } else {
    const matchIdx = sections.findIndex(
      (sec) => sec.heading.length > 0 && normalizeHeadingMatch(sec.heading) === targetMatchKey,
    );
    if (matchIdx >= 0) {
      const existing = sections[matchIdx]!;
      if (!existing.text.includes(sectionBody)) {
        sections[matchIdx] = {
          ...existing,
          text: joinAppendedText(existing.text, sectionBody),
        };
        autoMergedSectionCount = 1;
      }
    } else {
      const headingLine = ensureHeadingPrefix(targetHeadingRaw!);
      sections.push({
        key: headingLine,
        heading: headingLine,
        text: sectionBody,
      });
      autoMergedSectionCount = 1;
    }
  }

  const blocks = sections
    .map((s) => renderSection(s.heading, s.text))
    .filter((b): b is string => b !== null);
  const assembled = assembleMarkdown(nextFrontmatter, blocks);
  return {
    clean: true,
    mergedMarkdown: assembled,
    theirsPreferredMarkdown: assembled,
    conflictingSections: [],
    autoMergedSectionCount,
    frontmatterConflict: false,
  };
}

/**
 * Shared 3-way Markdown merger accepting the locked `ThreeWayMarkdownMergeInput` contract.
 * Reused by `proposals.ts` for auto-rebasing and by `storage.ts` for Git sync.
 */
export function threeWayMergeMarkdownWithInput(
  input: ThreeWayMarkdownMergeInput,
): ThreeWayMarkdownMergeResult {
  const baseMarkdown = input.baseMarkdown;
  const oursMarkdown = input.currentMarkdown;
  const theirsMarkdown = input.proposedMarkdown;
  const structuredPatch = input.structuredPatch ?? null;

  if (oursMarkdown === theirsMarkdown) {
    return {
      clean: true,
      mergedMarkdown: oursMarkdown,
      theirsPreferredMarkdown: theirsMarkdown,
      conflictingSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }
  if (baseMarkdown !== null && oursMarkdown === baseMarkdown) {
    return {
      clean: true,
      mergedMarkdown: theirsMarkdown,
      theirsPreferredMarkdown: theirsMarkdown,
      conflictingSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }
  if (baseMarkdown !== null && theirsMarkdown === baseMarkdown) {
    return {
      clean: true,
      mergedMarkdown: oursMarkdown,
      theirsPreferredMarkdown: oursMarkdown,
      conflictingSections: [],
      autoMergedSectionCount: 0,
      frontmatterConflict: false,
    };
  }

  // When no common ancestor Markdown is available but the draft carries explicit additive patch
  // intent (`wikiwiz_capture` or append-only `patch-node`), apply it non-destructively onto head.
  if (baseMarkdown === null && isProposalAdditiveStructuredPatch(structuredPatch)) {
    return applyAdditiveStructuredPatchOntoHead(oursMarkdown, structuredPatch);
  }

  const baseParts =
    baseMarkdown !== null
      ? splitMarkdownForMerge(baseMarkdown)
      : { frontmatterRaw: null, bodySections: [] };
  const oursParts = splitMarkdownForMerge(oursMarkdown);
  const theirsParts = splitMarkdownForMerge(theirsMarkdown);

  const fmMerge = mergeFrontmatter3Way(
    baseParts.frontmatterRaw,
    oursParts.frontmatterRaw,
    theirsParts.frontmatterRaw,
  );

  const baseMap = new Map(baseParts.bodySections.map((s) => [s.key, s]));
  const oursMap = new Map(oursParts.bodySections.map((s) => [s.key, s]));
  const theirsMap = new Map(theirsParts.bodySections.map((s) => [s.key, s]));

  const orderedKeys: string[] = [];
  const seenKeys = new Set<string>();
  for (const s of [...oursParts.bodySections, ...theirsParts.bodySections]) {
    if (!seenKeys.has(s.key)) {
      seenKeys.add(s.key);
      orderedKeys.push(s.key);
    }
  }

  const conflictingSections: MarkdownConflictSection[] = [];
  const mergedOursBlocks: string[] = [];
  const mergedTheirsBlocks: string[] = [];
  const keepBothBlocks: string[] = [];
  let autoMergedSectionCount = 0;

  for (const key of orderedKeys) {
    const bSec = baseMap.get(key);
    const oSec = oursMap.get(key);
    const tSec = theirsMap.get(key);
    const bText = bSec?.text ?? null;
    const oText = oSec?.text ?? null;
    const tText = tSec?.text ?? null;
    const heading = oSec?.heading || tSec?.heading || bSec?.heading || "";

    if (oText === tText) {
      const rendered = renderSection(heading, oText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
        keepBothBlocks.push(rendered);
      }
      continue;
    }
    if (bText !== null && oText === bText) {
      const rendered = renderSection(heading, tText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
        keepBothBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }
    if (bText !== null && tText === bText) {
      const rendered = renderSection(heading, oText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
        keepBothBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }
    // Auto-merge cleanly if one side added a section that wasn't in base or the other side.
    if (bText === null && oText === null && tText !== null) {
      const rendered = renderSection(heading, tText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
        keepBothBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }
    if (bText === null && tText === null && oText !== null) {
      const rendered = renderSection(heading, oText);
      if (rendered !== null) {
        mergedOursBlocks.push(rendered);
        mergedTheirsBlocks.push(rendered);
        keepBothBlocks.push(rendered);
      }
      autoMergedSectionCount += 1;
      continue;
    }

    // Append- & paragraph-level 3-way merge inside the same section.
    if (bText !== null && oText !== null && tText !== null) {
      const appended = tryAppendOnlySectionMerge(bText, oText, tText);
      if (appended !== null) {
        const rendered = renderSection(heading, appended);
        if (rendered !== null) {
          mergedOursBlocks.push(rendered);
          mergedTheirsBlocks.push(rendered);
          keepBothBlocks.push(rendered);
        }
        autoMergedSectionCount += 1;
        continue;
      }
    }

    // Also allow structured additive patch to append cleanly when both sides added under the same
    // heading (e.g. two fallback `## Notes` captures with no base section).
    if (
      bText === null &&
      oText !== null &&
      tText !== null &&
      isProposalAdditiveStructuredPatch(structuredPatch)
    ) {
      const patchHeading = structuredPatch.targetSectionHeading ?? structuredPatch.heading;
      if (
        typeof patchHeading === "string" &&
        normalizeHeadingMatch(patchHeading) === normalizeHeadingMatch(heading)
      ) {
        const body = structuredPatch.sectionBody.trim();
        const combined = oText.includes(body) ? oText : joinAppendedText(oText, body);
        const rendered = renderSection(heading, combined);
        if (rendered !== null) {
          mergedOursBlocks.push(rendered);
          mergedTheirsBlocks.push(rendered);
          keepBothBlocks.push(rendered);
        }
        autoMergedSectionCount += 1;
        continue;
      }
    }

    conflictingSections.push({
      key,
      heading: heading || "(document header)",
      oursText: oText ?? "",
      theirsText: tText ?? "",
      baseText: bText,
    });
    const oursRendered = renderSection(heading, oText);
    if (oursRendered !== null) {
      mergedOursBlocks.push(oursRendered);
    }
    const theirsRendered = renderSection(heading, tText);
    if (theirsRendered !== null) {
      mergedTheirsBlocks.push(theirsRendered);
    }
    const keepBothRendered = renderSection(
      heading,
      buildKeepBothSectionText(oText ?? "", tText ?? ""),
    );
    if (keepBothRendered !== null) {
      keepBothBlocks.push(keepBothRendered);
    }
  }

  const clean = !fmMerge.conflict && conflictingSections.length === 0;
  const mergedMarkdown = assembleMarkdown(fmMerge.frontmatterRaw, mergedOursBlocks);
  const theirsPreferredMarkdown = assembleMarkdown(
    fmMerge.conflict ? theirsParts.frontmatterRaw : fmMerge.frontmatterRaw,
    mergedTheirsBlocks,
  );
  const keepBothMarkdown = clean
    ? undefined
    : assembleMarkdown(fmMerge.frontmatterRaw, keepBothBlocks);

  return {
    clean,
    mergedMarkdown,
    theirsPreferredMarkdown,
    ...(keepBothMarkdown !== undefined ? { keepBothMarkdown } : {}),
    conflictingSections,
    autoMergedSectionCount,
    frontmatterConflict: fmMerge.conflict,
    ...(fmMerge.conflictingKeys.length > 0
      ? { conflictingFrontmatterKeys: fmMerge.conflictingKeys }
      : {}),
  };
}

/**
 * Deterministic 3-way frontmatter (`scopes`, `links`) + section + append/paragraph-level Markdown
 * merge (`D018` §5 + `D007` Sprint 18 amendment).
 * Never emits Git `<<<<<<<` conflict markers (`sync_never_writes_git_conflict_markers: true`).
 */
export function threeWayMergeMarkdown(
  baseMarkdown: string | null,
  oursMarkdown: string,
  theirsMarkdown: string,
  structuredPatch?: ProposalStructuredPatch | null,
): ThreeWayMergeResult {
  return threeWayMergeMarkdownWithInput({
    baseMarkdown,
    currentMarkdown: oursMarkdown,
    proposedMarkdown: theirsMarkdown,
    ...(structuredPatch !== undefined ? { structuredPatch } : {}),
  });
}
