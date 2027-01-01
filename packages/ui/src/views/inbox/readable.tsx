/**
 * Human-Readable Proposal Presentation (`src/client/views/inbox/readable.tsx` — `WOS-47`, `D007`).
 *
 * Replaces ransom-note word-interleaved diffs with three calm layers:
 * 1. **Plain-English Change Summary** - 1-2 sentences stating what changed and why, plus the
 *    frontmatter property delta pills rendered by the caller.
 * 2. **Clean Rendered Proposed Prose** - changed regions rendered through `RichMarkdownArticle`
 *    with normal typography. Inline `<del>` / `<ins>` highlights appear only when a paragraph is
 *    *otherwise identical* and `<= MAX_INLINE_WORD_DIFF_CHANGED_WORDS` words (`<= 18%`) moved.
 * 3. **`Compare with current` toggle** (`ProposalComparisonMode` `"rendered" | "before-after"`) -
 *    one click swaps in clean stacked "Current text" against "Proposed text" blocks.
 *
 * Pure helpers live in `./diff.ts`; this module only renders them, so the offline vnode harness
 * exercises every branch without a DOM.
 */

import { createElement, type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type {
  NodeTitleIndex,
  ProposalBriefV2,
  ProposalComparisonMode,
  ProposalHumanBrief,
  ProposalReasonPill,
} from "../../contracts.js";
import { stripCaptureProvenanceFooter } from "@wikiwiz/runtime/proposal-brief";
import {
  normalizeProseSymbols,
  renderRichInline,
  resolveNodeNavTitle,
  RichMarkdownArticle,
} from "../../design-system/index.js";
import {
  buildProseChangeGroups,
  buildReadableProseParagraphs,
  describeProposalChange,
  mapBriefV2ComparisonMode,
  resolveDefaultComparisonMode,
  toPlainSummaryText,
  type InlineDiffSegment,
  type ProposalChangeFacts,
} from "./diff.js";
import {
  formatReasonPillLabel,
  localizeBriefOriginLabel,
  proposalReasonPillTone,
} from "./labels.js";
import type { InboxTranslateFn } from "./messages.js";

// ============================================================================
// Inline word-run rendering (used only for tiny, otherwise-identical paragraphs)
// ============================================================================

interface InlineFormattingState {
  bold: boolean;
  code: boolean;
}

function renderSegmentWithState(
  rawSegmentText: string,
  state: InlineFormattingState,
  remainingTimelineAfterSegment: string,
  catalogIndex: NodeTitleIndex | undefined,
  keyPrefix: string,
): readonly (JSX.Element | string)[] {
  const normalized = normalizeProseSymbols(rawSegmentText).replace(
    /(^|\n)[ \t]*#{1,6}[ \t]+/gu,
    "$1",
  );
  const nodes: Array<JSX.Element | string> = [];
  let buffer = "";
  let tokenIdx = 0;

  const flushBuffer = (): void => {
    if (buffer.length === 0) {
      return;
    }
    const text = buffer;
    buffer = "";
    if (state.code) {
      nodes.push(
        <code key={`${keyPrefix}-cd-${tokenIdx++}`} className="ww-prose-inline-code">
          {text}
        </code>,
      );
    } else if (state.bold) {
      nodes.push(
        <strong key={`${keyPrefix}-bd-${tokenIdx++}`} className="ww-prose-strong">
          {text}
        </strong>,
      );
    } else {
      nodes.push(text);
    }
  };

  let idx = 0;
  while (idx < normalized.length) {
    // 1. Backtick-wrapped wikilink (`` `[[node-id]]` ``)
    if (!state.code && normalized[idx] === "`" && normalized.slice(idx + 1, idx + 3) === "[[") {
      const closeWl = normalized.indexOf("]]`", idx + 3);
      if (closeWl !== -1) {
        const wlTarget = normalized.slice(idx + 3, closeWl).trim();
        if (wlTarget.length > 0 && !wlTarget.includes("\n")) {
          flushBuffer();
          nodes.push(
            <span
              key={`${keyPrefix}-cwl-${tokenIdx++}`}
              className="ww-wikilink-chip ww-wikilink-static"
            >
              {resolveNodeNavTitle(wlTarget, catalogIndex)}
            </span>,
          );
          idx = closeWl + 3;
          continue;
        }
      }
    }

    // 2. Plain `[[node-id]]` wikilink
    if (!state.code && normalized[idx] === "[" && normalized[idx + 1] === "[") {
      const closeWl = normalized.indexOf("]]", idx + 2);
      if (closeWl !== -1) {
        const wlTarget = normalized.slice(idx + 2, closeWl).trim();
        if (wlTarget.length > 0 && !wlTarget.includes("\n")) {
          flushBuffer();
          nodes.push(
            <span
              key={`${keyPrefix}-wl-${tokenIdx++}`}
              className="ww-wikilink-chip ww-wikilink-static"
            >
              {resolveNodeNavTitle(wlTarget, catalogIndex)}
            </span>,
          );
          idx = closeWl + 2;
          continue;
        }
      }
    }

    // 3. Inline code delimiter (`` ` ``)
    if (normalized[idx] === "`") {
      const restInSegment = normalized.slice(idx + 1);
      if (state.code) {
        flushBuffer();
        state.code = false;
        idx += 1;
        continue;
      }
      if (restInSegment.includes("`") || remainingTimelineAfterSegment.includes("`")) {
        flushBuffer();
        state.code = true;
        idx += 1;
        continue;
      }
    }

    // 4. Bold delimiter (`**`)
    if (!state.code && normalized[idx] === "*" && normalized[idx + 1] === "*") {
      const restInSegment = normalized.slice(idx + 2);
      if (state.bold) {
        flushBuffer();
        state.bold = false;
        idx += 2;
        continue;
      }
      if (restInSegment.includes("**") || remainingTimelineAfterSegment.includes("**")) {
        flushBuffer();
        state.bold = true;
        idx += 2;
        continue;
      }
    }

    // 5. Markdown `[label](href)` link
    if (!state.code && normalized[idx] === "[") {
      const closeBracket = normalized.indexOf("](", idx + 1);
      if (closeBracket !== -1) {
        const closeParen = normalized.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          buffer += normalized.slice(idx + 1, closeBracket);
          idx = closeParen + 1;
          continue;
        }
      }
    }

    buffer += normalized[idx] ?? "";
    idx += 1;
  }

  flushBuffer();
  return nodes;
}

/** Renders `<del>` / `<ins>` word runs for a single tiny paragraph change. */
export function renderInlineWordSegments(
  segments: readonly InlineDiffSegment[],
  catalogIndex: NodeTitleIndex | undefined,
  blockKey: string,
): readonly JSX.Element[] {
  const beforeState: InlineFormattingState = { bold: false, code: false };
  const afterState: InlineFormattingState = { bold: false, code: false };

  return segments.map((segment, segmentIndex) => {
    const key = `${blockKey}-${segmentIndex}`;
    let remainingBefore = "";
    let remainingAfter = "";
    for (let look = segmentIndex + 1; look < segments.length; look += 1) {
      const future = segments[look]!;
      if (future.kind !== "added") {
        remainingBefore += future.text;
      }
      if (future.kind !== "removed") {
        remainingAfter += future.text;
      }
    }

    if (segment.kind === "removed") {
      const inner = renderSegmentWithState(
        segment.text,
        beforeState,
        remainingBefore,
        catalogIndex,
        key,
      );
      return createElement(
        "del",
        { key, className: "ww-inline-hunk-del", "data-inline-word": "removed" },
        ...inner,
      );
    }

    if (segment.kind === "added") {
      const inner = renderSegmentWithState(
        segment.text,
        afterState,
        remainingAfter,
        catalogIndex,
        key,
      );
      return createElement(
        "ins",
        { key, className: "ww-inline-hunk-ins", "data-inline-word": "added" },
        ...inner,
      );
    }

    // Context segment advances both timelines identically
    void renderSegmentWithState(
      segment.text,
      beforeState,
      remainingBefore,
      catalogIndex,
      `${key}-b`,
    );
    const inner = renderSegmentWithState(
      segment.text,
      afterState,
      remainingAfter,
      catalogIndex,
      key,
    );
    return <span key={key}>{inner}</span>;
  });
}

// ============================================================================
// 2. Clean Rendered Proposed Prose
// ============================================================================

export interface ProposalProposedProseProps {
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly catalogIndex?: NodeTitleIndex;
  readonly t: InboxTranslateFn;
  /** Optional callback to switch the enclosing comparison into `Before & after` (`D020` §3). */
  readonly onSwitchToBeforeAfter?: () => void;
}

/**
 * Default proposal body: clean, readable proposed prose. Rewritten/added paragraphs render
 * normally through `RichMarkdownArticle`; pure paragraph deletions surface explicitly as quiet
 * inline removal rows (`D020` §3), and only otherwise-identical tiny paragraphs keep inline word
 * highlights (`D007`, `MAX_INLINE_WORD_DIFF_RATIO = 0.18`).
 */
export function ProposalProposedProse({
  beforeMarkdown,
  afterMarkdown,
  catalogIndex,
  t,
  onSwitchToBeforeAfter,
}: ProposalProposedProseProps): JSX.Element {
  // Legacy `Captured live via wikiwiz_capture (...)` footers never belong in human-readable
  // preview prose (`D010`, `capture_prose_forbids_tool_tags`).
  const cleanBefore = useMemo(
    () => stripCaptureProvenanceFooter(beforeMarkdown),
    [beforeMarkdown],
  );
  const cleanAfter = useMemo(() => stripCaptureProvenanceFooter(afterMarkdown), [afterMarkdown]);
  const paragraphs = useMemo(
    () => buildReadableProseParagraphs(cleanBefore, cleanAfter),
    [cleanBefore, cleanAfter],
  );

  const blocks = useMemo(() => {
    const rendered: JSX.Element[] = [];
    let markdownBuffer: string[] = [];
    let removedRun: string[] = [];
    let blockIndex = 0;

    const flushMarkdown = (): void => {
      if (markdownBuffer.length === 0) {
        return;
      }
      const markdown = markdownBuffer.join("\n\n");
      markdownBuffer = [];
      rendered.push(
        <div
          key={`prose-${blockIndex}`}
          className="ww-read-prose-block"
          data-inline-rendered-prose="true"
        >
          <RichMarkdownArticle
            markdown={markdown}
            {...(catalogIndex !== undefined ? { catalogIndex } : {})}
            stripLeadingH1={false}
          />
        </div>,
      );
      blockIndex += 1;
    };

    const flushRemovedRun = (): void => {
      if (removedRun.length === 0) {
        return;
      }
      const count = removedRun.length;
      const noun = count === 1 ? t("changeNounParagraphOne") : t("changeNounParagraphMany");
      const preview = removedRun
        .map((raw) => toPlainSummaryText(raw))
        .filter((line) => line.length > 0)
        .join(" ");
      removedRun = [];
      rendered.push(
        <div
          key={`removed-${blockIndex}`}
          className="ww-read-removed-row"
          data-inline-block="removed"
          data-inline-removed-paragraph="true"
          data-removed-count={count}
        >
          <div className="ww-read-removed-head">
            <span className="ww-read-removed-label">
              {t("inlineRemovedParagraphsNotice", { count, noun })}
            </span>
            {onSwitchToBeforeAfter ? (
              <button
                type="button"
                className="ww-read-removed-action"
                data-action="inline-view-before-after"
                onClick={onSwitchToBeforeAfter}
              >
                {t("inlineViewInBeforeAfter")}
              </button>
            ) : null}
          </div>
          {preview.length > 0 ? (
            <p className="ww-read-removed-excerpt" data-inline-removed-excerpt="true">
              {preview}
            </p>
          ) : null}
        </div>,
      );
      blockIndex += 1;
    };

    for (const paragraph of paragraphs) {
      if (!paragraph.inlineWordDiff) {
        if (paragraph.afterMarkdown.length === 0) {
          flushMarkdown();
          removedRun.push(paragraph.beforeMarkdown);
          continue;
        }
        flushRemovedRun();
        const prefix =
          paragraph.headingLevel === null ? "" : `${"#".repeat(paragraph.headingLevel)} `;
        markdownBuffer.push(`${prefix}${paragraph.afterMarkdown}`);
        continue;
      }
      flushRemovedRun();
      flushMarkdown();
      const key = `word-${blockIndex}`;
      const children = renderInlineWordSegments(paragraph.segments, catalogIndex, key);
      if (paragraph.headingLevel !== null) {
        rendered.push(
          <div
            key={key}
            role="heading"
            aria-level={paragraph.headingLevel}
            className="ww-inline-hunk-line ww-inline-hunk-line-changed ww-inline-hunk-heading"
            data-inline-block="changed"
            data-inline-heading={paragraph.headingLevel}
            data-inline-word-diff="true"
          >
            {children}
          </div>,
        );
      } else {
        rendered.push(
          <p
            key={key}
            className="ww-inline-hunk-line ww-inline-hunk-line-changed"
            data-inline-block="changed"
            data-inline-word-diff="true"
          >
            {children}
          </p>,
        );
      }
      blockIndex += 1;
    }
    flushRemovedRun();
    flushMarkdown();

    return rendered;
  }, [paragraphs, catalogIndex, onSwitchToBeforeAfter, t]);

  if (paragraphs.length === 0) {
    return (
      <p className="ww-inline-hunk-muted" data-inline-no-prose="true">
        {t("inlineNoProseChanges")}
      </p>
    );
  }

  return (
    <div
      className="ww-inline-hunk-diff ww-read-proposed"
      data-inline-prose-diff="true"
      data-inline-proposed-prose="true"
    >
      {blocks}
    </div>
  );
}

// ============================================================================
// 3. `Before & after` block comparison
// ============================================================================

export interface ProposalBeforeAfterProps {
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly catalogIndex?: NodeTitleIndex;
  readonly t: InboxTranslateFn;
}

/** Clean stacked comparison of exactly the changed regions: `Current text` vs `Proposed text`. */
export function ProposalBeforeAfter({
  beforeMarkdown,
  afterMarkdown,
  catalogIndex,
  t,
}: ProposalBeforeAfterProps): JSX.Element {
  const cleanBefore = useMemo(
    () => stripCaptureProvenanceFooter(beforeMarkdown),
    [beforeMarkdown],
  );
  const cleanAfter = useMemo(() => stripCaptureProvenanceFooter(afterMarkdown), [afterMarkdown]);
  const groups = useMemo(
    () => buildProseChangeGroups(cleanBefore, cleanAfter),
    [cleanBefore, cleanAfter],
  );

  if (groups.length === 0) {
    return (
      <p className="ww-inline-hunk-muted" data-inline-compare-empty="true">
        {t("compareNoProseChanges")}
      </p>
    );
  }

  return (
    <div className="ww-read-compare-blocks" data-inline-compare-blocks="true">
      {groups.map((group, index) => (
        <div
          key={`compare-${index}`}
          className="ww-read-compare-group"
          data-inline-compare-group="true"
        >
          <div className="ww-read-compare-pane" data-compare-before="true">
            <div className="ww-read-compare-pane-head">{t("compareCurrentHeading")}</div>
            {group.beforeMarkdown.trim().length > 0 ? (
              <RichMarkdownArticle
                markdown={group.beforeMarkdown}
                {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                stripLeadingH1={false}
              />
            ) : (
              <p className="ww-inline-hunk-muted" data-compare-before-empty="true">
                {t("compareNoCurrentText")}
              </p>
            )}
          </div>
          <div
            className="ww-read-compare-pane ww-read-compare-pane-after"
            data-compare-after="true"
          >
            <div className="ww-read-compare-pane-head">{t("compareProposedHeading")}</div>
            {group.afterMarkdown.trim().length > 0 ? (
              <RichMarkdownArticle
                markdown={group.afterMarkdown}
                {...(catalogIndex !== undefined ? { catalogIndex } : {})}
                stripLeadingH1={false}
              />
            ) : (
              <p className="ww-inline-hunk-muted" data-compare-after-empty="true">
                {t("compareNoProposedText")}
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export interface ProposalComparisonProps extends Omit<ProposalProposedProseProps, "onSwitchToBeforeAfter"> {
  /** Optional initial mode override (tests and deep links). Defaults from `briefV2` / `>30%` rewrite rules. */
  readonly initialMode?: ProposalComparisonMode;
  /** Optional `D020` brief supplying `defaultComparisonMode` (`"proposed" | "before-after"`). */
  readonly briefV2?: ProposalBriefV2 | null;
  /** Optional conflict hint defaulting comparison to `Before & after`. */
  readonly isConflict?: boolean;
  /** Optional identity key resetting manual mode toggle when switching proposals. */
  readonly proposalKey?: string;
}

function buildComparisonScopeCaption(
  beforeMarkdown: string,
  afterMarkdown: string,
  t: InboxTranslateFn,
): string {
  const facts = describeProposalChange({
    operation: "patch-node",
    beforeMarkdown,
    afterMarkdown,
  });
  const parts: string[] = [];
  if (facts.rewrittenParagraphCount > 0) {
    parts.push(
      t("inlineScopeCaptionUpdated", {
        count: facts.rewrittenParagraphCount,
        noun: pluralNoun(
          facts.rewrittenParagraphCount,
          "changeNounParagraphOne",
          "changeNounParagraphMany",
          t,
        ),
      }),
    );
  }
  if (facts.addedParagraphCount > 0) {
    parts.push(
      t("inlineScopeCaptionAdded", {
        count: facts.addedParagraphCount,
        noun: pluralNoun(
          facts.addedParagraphCount,
          "changeNounParagraphOne",
          "changeNounParagraphMany",
          t,
        ),
      }),
    );
  }
  if (facts.removedParagraphCount > 0) {
    parts.push(
      t("inlineScopeCaptionRemoved", {
        count: facts.removedParagraphCount,
        noun: pluralNoun(
          facts.removedParagraphCount,
          "changeNounParagraphOne",
          "changeNounParagraphMany",
          t,
        ),
      }),
    );
  }
  return parts.join(" · ");
}

/**
 * The `Proposed | Before & after` switch (`"rendered"` | `"before-after"`). Defaults to `Proposed`
 * for normal edits and automatically defaults to `Before & after` for `>30%` rewrites, pure
 * deletions, conflicts, and `briefV2.defaultComparisonMode === "before-after"` (`D020` §3).
 */
export function ProposalComparison({
  beforeMarkdown,
  afterMarkdown,
  catalogIndex,
  t,
  initialMode,
  briefV2,
  isConflict = false,
  proposalKey,
}: ProposalComparisonProps): JSX.Element {
  const resolvedDefaultMode = useMemo<ProposalComparisonMode>(() => {
    if (initialMode !== undefined) {
      return initialMode;
    }
    if (briefV2) {
      return mapBriefV2ComparisonMode(briefV2.defaultComparisonMode);
    }
    return resolveDefaultComparisonMode({
      beforeMarkdown,
      afterMarkdown,
      isConflict,
    });
  }, [initialMode, briefV2, beforeMarkdown, afterMarkdown, isConflict]);

  const [mode, setMode] = useState<ProposalComparisonMode>(resolvedDefaultMode);
  const lastProposalKeyRef = useRef<string | undefined>(proposalKey);
  useEffect(() => {
    if (proposalKey !== lastProposalKeyRef.current) {
      lastProposalKeyRef.current = proposalKey;
      setMode(resolvedDefaultMode);
    }
  }, [proposalKey, resolvedDefaultMode]);

  const scopeCaption = useMemo(
    () => buildComparisonScopeCaption(beforeMarkdown, afterMarkdown, t),
    [beforeMarkdown, afterMarkdown, t],
  );

  return (
    <section
      className="ww-read-compare"
      data-inline-comparison="true"
      data-inline-compare-mode={mode}
      aria-label={t("compareWithCurrent")}
    >
      <div className="ww-read-compare-bar">
        <span className="ww-read-compare-label" data-inline-compare-caption="true">
          {scopeCaption}
        </span>
        <div className="ww-inbox-segmented" role="group" aria-label={t("compareWithCurrent")}>
          <button
            type="button"
            aria-pressed={mode === "rendered"}
            data-compare-mode-button="rendered"
            onClick={() => setMode("rendered")}
          >
            {t("compareRenderedMode")}
          </button>
          <button
            type="button"
            aria-pressed={mode === "before-after"}
            data-compare-mode-button="before-after"
            onClick={() => setMode("before-after")}
          >
            {t("compareBeforeAfterMode")}
          </button>
        </div>
      </div>

      {mode === "rendered" ? (
        <ProposalProposedProse
          beforeMarkdown={beforeMarkdown}
          afterMarkdown={afterMarkdown}
          {...(catalogIndex !== undefined ? { catalogIndex } : {})}
          t={t}
          onSwitchToBeforeAfter={() => setMode("before-after")}
        />
      ) : (
        <ProposalBeforeAfter
          beforeMarkdown={beforeMarkdown}
          afterMarkdown={afterMarkdown}
          {...(catalogIndex !== undefined ? { catalogIndex } : {})}
          t={t}
        />
      )}
    </section>
  );
}

// ============================================================================
// 1. Plain-English Change Summary
// ============================================================================

function pluralNoun(
  count: number,
  singularKey: Parameters<InboxTranslateFn>[0],
  pluralKey: Parameters<InboxTranslateFn>[0],
  t: InboxTranslateFn,
): string {
  return count === 1 ? t(singularKey) : t(pluralKey);
}

function joinSummaryPhrases(phrases: readonly string[], t: InboxTranslateFn): string {
  if (phrases.length <= 1) {
    return phrases[0] ?? "";
  }
  if (phrases.length === 2) {
    return `${phrases[0]}${t("summaryListConjunction")}${phrases[1]}`;
  }
  const head = phrases.slice(0, -1).join(t("summaryListSeparator"));
  return `${head}${t("summaryListSeparator")}${t("summaryListConjunction")}${phrases[phrases.length - 1]}`;
}

function changeVerbKey(operation: ProposalChangeFacts["operation"]) {
  switch (operation) {
    case "supersede-node":
      return "changeVerbSupersede" as const;
    case "flag-needs-review":
      return "changeVerbFlag" as const;
    case "archive-node":
      return "changeVerbArchive" as const;
    default:
      return "changeVerbUpdate" as const;
  }
}

/**
 * Legacy mechanical summary builder, retained only for callers that have change facts but no
 * `ProposalHumanBrief`. The Inbox itself renders the uncut 4-Part Human Review Brief instead
 * (`D010`, `WOS-66`), so no review surface echoes `"Adds a new <type> document: <Title>"` anymore.
 */
export function formatChangeHeadline(
  facts: ProposalChangeFacts,
  input: { readonly title: string; readonly typeLabel: string },
  t: InboxTranslateFn,
): string {
  const title = input.title.trim();
  if (facts.operation === "create-node") {
    return t("changeSummaryCreate", {
      type: input.typeLabel.toLowerCase(),
      title,
    });
  }

  const verb = t(changeVerbKey(facts.operation));
  const details: string[] = [];
  if (facts.rewrittenParagraphCount > 0) {
    details.push(
      t("changeDetailRewrites", {
        count: facts.rewrittenParagraphCount,
        noun: pluralNoun(
          facts.rewrittenParagraphCount,
          "changeNounParagraphOne",
          "changeNounParagraphMany",
          t,
        ),
      }),
    );
  }
  if (facts.addedParagraphCount > 0) {
    details.push(
      t("changeDetailAdds", {
        count: facts.addedParagraphCount,
        noun: pluralNoun(
          facts.addedParagraphCount,
          "changeNounParagraphOne",
          "changeNounParagraphMany",
          t,
        ),
      }),
    );
  }
  if (facts.removedParagraphCount > 0) {
    details.push(
      t("changeDetailRemoves", {
        count: facts.removedParagraphCount,
        noun: pluralNoun(
          facts.removedParagraphCount,
          "changeNounParagraphOne",
          "changeNounParagraphMany",
          t,
        ),
      }),
    );
  }
  if (facts.propertyChangeCount > 0) {
    details.push(
      t("changeDetailProperties", {
        count: facts.propertyChangeCount,
        noun: pluralNoun(
          facts.propertyChangeCount,
          "changeNounPropertyOne",
          "changeNounPropertyMany",
          t,
        ),
      }),
    );
  }

  if (details.length === 0) {
    return t("changeSummaryNoChanges", { verb, title });
  }
  return t("changeSummaryUpdate", {
    verb,
    title,
    detail: joinSummaryPhrases(details, t),
  });
}

export interface ProposalReasonPillBadgeProps {
  readonly pill: ProposalReasonPill;
  readonly t: InboxTranslateFn;
}

/** Semantic soft-tinted 1-pill reason badge (`D020` §1). */
export function ProposalReasonPillBadge({ pill, t }: ProposalReasonPillBadgeProps): JSX.Element {
  const tone = proposalReasonPillTone(pill);
  return (
    <span
      className={`ww-reason-pill ww-reason-pill-${tone}`}
      data-proposal-reason-pill={pill}
      data-reason-pill-tone={tone}
    >
      {formatReasonPillLabel(pill, t)}
    </span>
  );
}

export interface ProposalBriefV2BlockProps {
  readonly brief: ProposalBriefV2;
  readonly t: InboxTranslateFn;
  readonly locale?: string;
  /** When `true`, renders the 1-pill + quiet origin line above the 2-part brief. */
  readonly showHeader?: boolean;
  /** When `true`, renders flat inside an inline shell without nested outer borders (`D020` §3). */
  readonly flat?: boolean;
  readonly children?: ReactNode;
}

/**
 * `D020` Compact 1-pill + 2-part implication-first brief:
 * - Optional 1 semantic reason pill + quiet origin/time (`showHeader`)
 * - Part 1: `summary` (1–2 crisp sentences, plus verbatim `"You said: ..."` quote when present)
 * - Part 2: `impactLines` + optional property deltas (`children`), omitted entirely when empty.
 */
export function ProposalBriefV2Block({
  brief,
  t,
  locale = "en",
  showHeader = false,
  flat = false,
  children,
}: ProposalBriefV2BlockProps): JSX.Element {
  const localizedOrigin = localizeBriefOriginLabel(brief.originLabel, t, locale);
  const hasImpact = brief.impactLines.length > 0 || Boolean(children);

  return (
    <section
      className={flat ? "ww-read-brief-v2 ww-read-brief-v2-flat" : "ww-read-brief-v2"}
      data-inline-change-summary="true"
      data-inbox-brief-v2="true"
      data-brief-reason-pill={brief.reasonPill}
      aria-label={t("briefHeading")}
    >
      {showHeader ? (
        <div className="ww-read-brief-v2-head">
          <ProposalReasonPillBadge pill={brief.reasonPill} t={t} />
          <span className="ww-read-brief-v2-origin" data-proposal-origin="true">
            {localizedOrigin}
          </span>
        </div>
      ) : null}

      <p className="ww-read-brief-v2-summary" data-brief-part="summary" data-brief-summary="true">
        {renderRichInline(brief.summary, {}, "brief-summary")}
      </p>

      {brief.userDirectedQuote ? (
        <blockquote className="ww-read-brief-v2-quote" data-brief-quote="true">
          <span className="ww-read-brief-v2-quote-prefix">{t("quoteYouSaidPrefix")} </span>
          <span>&ldquo;{brief.userDirectedQuote}&rdquo;</span>
        </blockquote>
      ) : null}

      {hasImpact ? (
        <div className="ww-read-brief-v2-impact" data-brief-part="impact" data-brief-impact="true">
          {brief.impactLines.length > 0 ? (
            <ul className="ww-read-brief-v2-impact-list">
              {brief.impactLines.map((line, index) => (
                <li
                  key={`${index}-${line}`}
                  className="ww-read-brief-v2-impact-item"
                  data-brief-impact-line="true"
                >
                  {renderRichInline(line, {}, `brief-impact-${index}`)}
                </li>
              ))}
            </ul>
          ) : null}
          {children}
        </div>
      ) : null}
    </section>
  );
}

export interface ProposalChangeSummaryProps {
  /** Preferred `D020` 1-pill + 2-part brief. */
  readonly briefV2?: ProposalBriefV2;
  /** Optional legacy brief input (rendered without canned 4-part boilerplate). */
  readonly humanBrief?: ProposalHumanBrief;
  readonly t: InboxTranslateFn;
  readonly locale?: string;
  readonly showHeader?: boolean;
  readonly flat?: boolean;
  /** Optional property delta pills rendered inside Part 2. */
  readonly children?: ReactNode;
}

/**
 * Compact 2-part Review Brief (`D020`), replacing the retired 4-part `D010` boilerplate box.
 * Zero `Context` / `Why it matters` / `Why this needs your call` filler ever renders.
 */
export function ProposalChangeSummary({
  briefV2,
  humanBrief,
  t,
  locale = "en",
  showHeader = false,
  flat = false,
  children,
}: ProposalChangeSummaryProps): JSX.Element {
  if (briefV2) {
    return (
      <ProposalBriefV2Block
        brief={briefV2}
        t={t}
        locale={locale}
        showHeader={showHeader}
        flat={flat}
      >
        {children}
      </ProposalBriefV2Block>
    );
  }

  return (
    <section
      className={flat ? "ww-read-brief-v2 ww-read-brief-v2-flat" : "ww-read-brief-v2"}
      data-inline-change-summary="true"
      data-inbox-brief-v2="true"
      aria-label={t("briefHeading")}
    >
      {humanBrief?.proposedChange ? (
        <p className="ww-read-brief-v2-summary" data-brief-part="summary" data-brief-summary="true">
          {humanBrief.proposedChange}
        </p>
      ) : null}
      {children ? (
        <div className="ww-read-brief-v2-impact" data-brief-part="impact" data-brief-impact="true">
          {children}
        </div>
      ) : null}
    </section>
  );
}

// ============================================================================
// Stale-proposal (`stale-base`) safety banner
// ============================================================================

export interface ProposalStaleBannerProps {
  readonly t: InboxTranslateFn;
  readonly onDismissOutdated: () => void;
  readonly onEditAgainstCurrent: () => void;
  readonly submitting?: boolean;
  readonly missingAncestor?: boolean;
  readonly autoMergedSectionCount?: number;
  readonly conflictSectionCount?: number;
  readonly keepBothMarkdown?: string | null;
  readonly onKeepBoth?: () => void;
  readonly onDraftCombined?: () => void;
}

/**
 * Normalizes prose for duplicate-summary checks (lowercase, strip Markdown syntax/punctuation/spaces).
 */
export function normalizeProseForDedup(raw: string): string {
  return toPlainSummaryText(stripCaptureProvenanceFooter(raw))
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Returns `true` when the card/hunk summary sentence already appears identically in the proposed
 * prose body so we never print the exact same sentence twice on screen.
 */
export function isDuplicateSummaryProse(summary: string, proposedBody: string): boolean {
  const normSummary = normalizeProseForDedup(summary);
  if (normSummary.length < 16) {
    return false;
  }
  const normBody = normalizeProseForDedup(proposedBody);
  if (normBody.length === 0) {
    return false;
  }
  return normBody === normSummary || normBody.includes(normSummary);
}

/**
 * Composes a safe, marker-free fallback combined Markdown when `item.keepBothMarkdown` is absent
 * on a diverged draft (`WOS-192`).
 */
export function buildKeepBothFallbackMarkdown(
  currentMarkdown: string,
  proposedMarkdown: string,
): string {
  const current = currentMarkdown.trimEnd();
  const proposedBody = stripCaptureProvenanceFooter(
    proposedMarkdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, ""),
  ).trim();
  if (current.length === 0) {
    return proposedMarkdown;
  }
  if (proposedBody.length === 0) {
    return currentMarkdown;
  }
  if (current.includes(proposedBody)) {
    return currentMarkdown;
  }
  return `${current}\n\n---\n\n**Alternative proposed note:**\n\n${proposedBody}\n`;
}

/**
 * Calm neutral overlap notice for diverged drafts (`WOS-192`, `D007` Sprint 18 amendment):
 * subtle warm tint, NO thick left border, zero Git jargon, never says "outdated".
 */
export function ProposalStaleBanner({
  t,
  onDismissOutdated,
  onEditAgainstCurrent,
  submitting = false,
  missingAncestor = false,
  autoMergedSectionCount = 0,
  conflictSectionCount = 0,
  keepBothMarkdown,
  onKeepBoth,
  onDraftCombined,
}: ProposalStaleBannerProps): JSX.Element {
  const [keepBothPreviewOpen, setKeepBothPreviewOpen] = useState<boolean>(false);
  const [readyOpen, setReadyOpen] = useState<boolean>(false);

  const summaryParts: string[] = [];
  if (conflictSectionCount > 0) {
    summaryParts.push(
      conflictSectionCount === 1
        ? t("overlapConflictCountOne")
        : t("overlapConflictCountMany", { count: conflictSectionCount }),
    );
  }
  if (autoMergedSectionCount > 0) {
    summaryParts.push(
      autoMergedSectionCount === 1
        ? t("overlapReadyCountOne")
        : t("overlapReadyCountMany", { count: autoMergedSectionCount }),
    );
  }

  return (
    <div
      className="ww-overlap-notice ww-inline-hunk-stale"
      role="note"
      data-inline-stale-banner="true"
    >
      <div className="ww-overlap-notice-title">{t("staleProposalTitle")}</div>
      <div className="ww-overlap-notice-body">
        {missingAncestor ? t("staleProposalMissingAncestorBody") : t("staleProposalBody")}
      </div>

      {summaryParts.length > 0 ? (
        <div className="ww-overlap-section-meta">
          <span>{summaryParts.join(" · ")}</span>
          {autoMergedSectionCount > 0 ? (
            <button
              type="button"
              className="ww-overlap-link-btn"
              data-action="toggle-ready-sections"
              aria-expanded={readyOpen}
              onClick={() => setReadyOpen((open) => !open)}
            >
              {readyOpen ? t("overlapHideReady") : t("overlapShowReady")}
            </button>
          ) : null}
        </div>
      ) : null}

      {readyOpen && autoMergedSectionCount > 0 ? (
        <div className="ww-overlap-ready-note" data-overlap-ready-sections="true">
          {t("teamConflictAutoMergedNote", { count: autoMergedSectionCount })}
        </div>
      ) : null}

      {keepBothPreviewOpen && typeof keepBothMarkdown === "string" && keepBothMarkdown.trim().length > 0 ? (
        <div className="ww-overlap-keepboth-preview" data-overlap-keepboth-preview="true">
          <div className="ww-overlap-keepboth-head">
            <span>{t("overlapKeepBothPreviewHeading")}</span>
            <button
              type="button"
              className="ww-overlap-link-btn"
              onClick={() => setKeepBothPreviewOpen(false)}
            >
              {t("overlapBackAction")}
            </button>
          </div>
          <div className="ww-overlap-keepboth-body">
            <div className="ww-overlap-keepboth-label">{t("overlapKeepBothCombinedLabel")}</div>
            <RichMarkdownArticle
              markdown={stripCaptureProvenanceFooter(
                keepBothMarkdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, ""),
              )}
              stripLeadingH1={false}
            />
          </div>
          {onKeepBoth ? (
            <div className="ww-inline-hunk-stale-actions">
              <button
                type="button"
                className="ww-btn ww-btn-primary"
                data-action="apply-keep-both"
                disabled={submitting}
                onClick={onKeepBoth}
              >
                {t("overlapApplyKeepBothAction")}
              </button>
              <button
                type="button"
                className="ww-btn"
                disabled={submitting}
                onClick={() => setKeepBothPreviewOpen(false)}
              >
                {t("actionCancel")}
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          className="ww-inline-hunk-stale-actions ww-overlap-actions"
          data-overlap-actions="true"
          data-overlap-has-ai={onDraftCombined ? "true" : "false"}
        >
          <div className="ww-overlap-actions-primary">
            {onKeepBoth ? (
              <button
                type="button"
                className="ww-btn ww-btn-primary"
                data-action="inline-keep-both"
                disabled={submitting}
                onClick={() => {
                  if (typeof keepBothMarkdown === "string" && keepBothMarkdown.trim().length > 0) {
                    setKeepBothPreviewOpen(true);
                    return;
                  }
                  onKeepBoth();
                }}
              >
                {t("overlapKeepBothAction")}
              </button>
            ) : null}
            <button
              type="button"
              className="ww-btn"
              data-action="inline-edit-against-current"
              disabled={submitting}
              onClick={onEditAgainstCurrent}
            >
              {t("staleProposalEditAction")}
            </button>
            {onDraftCombined ? (
              <button
                type="button"
                className="ww-btn"
                data-action="inline-draft-combined"
                disabled={submitting}
                onClick={onDraftCombined}
              >
                {t("teamConflictDraftCombined")}
              </button>
            ) : null}
          </div>
          <div className="ww-overlap-actions-secondary">
            <button
              type="button"
              className="ww-btn ww-btn-ghost ww-overlap-dismiss-btn"
              data-action="inline-dismiss-outdated"
              disabled={submitting}
              onClick={onDismissOutdated}
            >
              {t("staleProposalDismissAction")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
