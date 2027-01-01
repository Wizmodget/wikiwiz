/**
 * Pure Markdown, Frontmatter & Human Property-Delta Helpers for View 2: Review Queue
 * (`WOS-7`, `WOS-23`).
 *
 * Zero DOM or Node dependencies so the same helpers run offline in `node --test`
 * and inside the browser Lazy-CJS bundle:
 * - Splits YAML frontmatter from clean Markdown prose (`parseFrontmatter`).
 * - Extracts structured `delivery`, `scopes`, and `invariants` from proposed frontmatter
 *   so `Rendered preview` renders `DeliveryBadge` + `InvariantsSpecTable` cleanly.
 * - Formats frontmatter modifications into plain-English property delta badges
 *   (`Delivery: In progress → Shipped`, `Status: Draft → Active truth`) with zero raw YAML.
 * - Computes bounded LCS unified & side-by-side line diffs on demand.
 */

import {
  AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO,
  DELIVERY_STATES,
  EPISTEMIC_STATUSES,
  NODE_TYPES,
  isProposalBriefV2ComparisonMode,
  isProposalEscalationKind,
  isProposalReasonPill,
  type DeliveryState,
  type EpistemicStatus,
  type InboxProposalItem,
  type InvariantScalar,
  type InvariantValue,
  type NodeInvariants,
  type NodeType,
  type ProposalBriefV2,
  type ProposalBriefV2ComparisonMode,
  type ProposalComparisonMode,
  type ProposalHumanBrief,
  type ProposalOperation,
  type ScopeSelector,
} from "../../contracts.js";
import {
  buildDeterministicProposalHumanBrief,
  buildProposalBriefV2,
  computeProposalMarkdownDiffMetrics,
  stripCaptureProvenanceFooter,
} from "@wikiwiz/runtime/proposal-brief";
import { shouldRenderInlineWordDiff, type NodeTitleIndex } from "../../contracts.js";
import {
  type BadgeTone,
  describeCertification,
  describeDelivery,
  formatExternalWorkRef,
  formatNodeTypeLabel,
  humanizeInvariantKey,
  parseRichMarkdownBlocks,
  resolveNodeTitle,
  slugifySectionAnchor,
  stripMarkdownInlineFormatting,
} from "../../design-system/index.js";

/** Hard ceiling per side so a pathological proposal can never freeze the triage UI. */
export const DEFAULT_DIFF_MAX_LINES = 800;

export interface FrontmatterDocument {
  /** Raw inner frontmatter lines (`null` when the document has no `---` block). */
  readonly raw: string | null;
  /** Top-level frontmatter fields; nested lines are folded into their owning key. */
  readonly fields: Readonly<Record<string, string>>;
  /** Markdown body after the closing frontmatter fence (whole document when absent). */
  readonly body: string;
  /** 1-based line number where `body` starts. */
  readonly bodyStartLine: number;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

/**
 * Splits a document into optional YAML frontmatter and body.
 * Tolerant by design: an unterminated `---` fence is treated as body Markdown (never throws).
 */
export function parseFrontmatter(markdown: string): FrontmatterDocument {
  const text = normalizeNewlines(markdown);
  const lines = text.split("\n");
  const opening = lines.length > 0 && lines[0] === "---";
  if (!opening) {
    return { raw: null, fields: {}, body: text, bodyStartLine: 1 };
  }

  let closingIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === "---") {
      closingIndex = index;
      break;
    }
  }
  if (closingIndex === -1) {
    return { raw: null, fields: {}, body: text, bodyStartLine: 1 };
  }

  const rawLines = lines.slice(1, closingIndex);
  const fields: Record<string, string> = {};
  let currentKey: string | null = null;

  for (const line of rawLines) {
    const indented = /^\s+/u.test(line);
    if (indented && currentKey !== null) {
      const folded = line.trim();
      const existing = fields[currentKey] as string;
      fields[currentKey] = existing.length > 0 ? `${existing}\n${folded}` : folded;
      continue;
    }
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/u.exec(line);
    if (match === null) {
      currentKey = null;
      continue;
    }
    const key = match[1] as string;
    currentKey = key;
    fields[key] = (match[2] as string).trim();
  }

  const body = lines.slice(closingIndex + 1).join("\n");
  return {
    raw: rawLines.join("\n"),
    fields,
    body,
    bodyStartLine: closingIndex + 2,
  };
}

function stripYamlQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseYamlScalar(raw: string): InvariantScalar {
  const unquoted = stripYamlQuotes(raw);
  const wasQuoted = unquoted !== raw.trim();
  if (wasQuoted) {
    return unquoted;
  }
  if (unquoted === "true") return true;
  if (unquoted === "false") return false;
  if (unquoted === "null" || unquoted === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/u.test(unquoted)) {
    const num = Number(unquoted);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return unquoted;
}

function parseYamlStringList(rawField: string | undefined): readonly string[] {
  if (!rawField) {
    return [];
  }
  const trimmed = rawField.trim();
  if (trimmed.length === 0 || trimmed === "[]" || trimmed === "{}") {
    return [];
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) {
      return [];
    }
    return inner
      .split(",")
      .map((entry) => stripYamlQuotes(entry))
      .filter((entry) => entry.length > 0);
  }
  const items: string[] = [];
  for (const line of trimmed.split("\n")) {
    const bullet = /^-\s*(.+)$/u.exec(line.trim());
    if (bullet?.[1]) {
      items.push(stripYamlQuotes(bullet[1]));
    } else if (line.trim().length > 0 && !line.trim().endsWith(":")) {
      items.push(stripYamlQuotes(line));
    }
  }
  return items;
}

/** Extracts `delivery` from parsed frontmatter when it matches a valid `DeliveryState`. */
export function parseProposedDelivery(doc: FrontmatterDocument): DeliveryState | undefined {
  const raw = doc.fields.delivery ? stripYamlQuotes(doc.fields.delivery) : "";
  if ((DELIVERY_STATES as readonly string[]).includes(raw)) {
    return raw as DeliveryState;
  }
  return undefined;
}

/** Extracts `scopes` from parsed frontmatter, falling back to `proposal.scopes`. */
export function parseProposedScopes(
  doc: FrontmatterDocument,
  fallbackScopes: readonly ScopeSelector[] = [],
): readonly ScopeSelector[] {
  const fromDoc = parseYamlStringList(doc.fields.scopes).filter((item) => item.includes(":"));
  if (fromDoc.length > 0) {
    return fromDoc as readonly ScopeSelector[];
  }
  return fallbackScopes;
}

/**
 * Extracts structured `invariants` from a `FrontmatterDocument` so `InvariantsSpecTable`
 * renders locked numeric/boolean/string/list invariants cleanly in `Rendered preview`.
 */
export function parseProposedInvariants(doc: FrontmatterDocument): NodeInvariants {
  if (!doc.raw) {
    return {};
  }
  const lines = doc.raw.split("\n");
  const result: Record<string, InvariantValue> = {};

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const topMatch = /^invariants\s*:\s*(.*)$/u.exec(line);
    if (!topMatch) {
      index += 1;
      continue;
    }
    const inlineRest = (topMatch[1] ?? "").trim();
    if (inlineRest === "{}" || inlineRest === "null") {
      return {};
    }
    index += 1;
    let activeArrayKey: string | null = null;
    let activeArrayItems: InvariantScalar[] = [];

    const flushArray = (): void => {
      if (activeArrayKey !== null) {
        result[activeArrayKey] = activeArrayItems;
        activeArrayKey = null;
        activeArrayItems = [];
      }
    };

    while (index < lines.length) {
      const subLine = lines[index] ?? "";
      if (subLine.trim().length === 0) {
        index += 1;
        continue;
      }
      if (!/^\s+/u.test(subLine)) {
        break;
      }
      const trimmedSub = subLine.trim();
      const listMatch = /^-\s*(.+)$/u.exec(trimmedSub);
      if (listMatch && listMatch[1] && activeArrayKey !== null) {
        activeArrayItems.push(parseYamlScalar(listMatch[1]));
        index += 1;
        continue;
      }

      const kvMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/u.exec(trimmedSub);
      if (kvMatch && kvMatch[1]) {
        flushArray();
        const invKey = kvMatch[1];
        const invVal = (kvMatch[2] ?? "").trim();
        if (invVal.length === 0) {
          activeArrayKey = invKey;
          activeArrayItems = [];
        } else if (invVal.startsWith("[") && invVal.endsWith("]")) {
          const inner = invVal.slice(1, -1).trim();
          result[invKey] =
            inner.length === 0
              ? []
              : inner.split(",").map((part) => parseYamlScalar(part));
        } else {
          result[invKey] = parseYamlScalar(invVal);
        }
      }
      index += 1;
    }
    flushArray();
    break;
  }

  return result;
}

function splitBodyLines(text: string): readonly string[] {
  const normalized = normalizeNewlines(text);
  if (normalized.length === 0) {
    return [];
  }
  const lines = normalized.split("\n");
  // A trailing newline terminates the last line rather than opening an empty one.
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

export type DiffLineKind = "context" | "added" | "removed";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  /** 1-based canonical line number (`null` for added lines). */
  readonly oldLineNumber: number | null;
  /** 1-based proposed line number (`null` for removed lines). */
  readonly newLineNumber: number | null;
}

export interface MarkdownDiff {
  readonly lines: readonly DiffLine[];
  readonly truncated: boolean;
  readonly addedCount: number;
  readonly removedCount: number;
}

/**
 * Classic LCS line diff (`before` = canonical, `after` = proposed).
 * Bounded by `maxLines` per side to keep worst-case memory predictable.
 */
export function diffMarkdownLines(
  before: string,
  after: string,
  options: { readonly maxLines?: number } = {},
): MarkdownDiff {
  const maxLines = options.maxLines ?? DEFAULT_DIFF_MAX_LINES;
  const beforeAll = splitBodyLines(before);
  const afterAll = splitBodyLines(after);
  const truncated = beforeAll.length > maxLines || afterAll.length > maxLines;
  const beforeLines = truncated ? beforeAll.slice(0, maxLines) : beforeAll;
  const afterLines = truncated ? afterAll.slice(0, maxLines) : afterAll;

  const oldCount = beforeLines.length;
  const newCount = afterLines.length;
  const width = newCount + 1;
  const table = new Int32Array((oldCount + 1) * width);

  for (let oldIndex = oldCount - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newCount - 1; newIndex >= 0; newIndex -= 1) {
      const cell = oldIndex * width + newIndex;
      if (beforeLines[oldIndex] === afterLines[newIndex]) {
        table[cell] = (table[(oldIndex + 1) * width + (newIndex + 1)] as number) + 1;
      } else {
        const down = table[(oldIndex + 1) * width + newIndex] as number;
        const right = table[oldIndex * width + (newIndex + 1)] as number;
        table[cell] = down >= right ? down : right;
      }
    }
  }

  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let oldIndex = 0;
  let newIndex = 0;

  while (oldIndex < oldCount && newIndex < newCount) {
    if (beforeLines[oldIndex] === afterLines[newIndex]) {
      lines.push({
        kind: "context",
        text: beforeLines[oldIndex] as string,
        oldLineNumber: oldIndex + 1,
        newLineNumber: newIndex + 1,
      });
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    const down = table[(oldIndex + 1) * width + newIndex] as number;
    const right = table[oldIndex * width + (newIndex + 1)] as number;
    if (down >= right) {
      lines.push({
        kind: "removed",
        text: beforeLines[oldIndex] as string,
        oldLineNumber: oldIndex + 1,
        newLineNumber: null,
      });
      removedCount += 1;
      oldIndex += 1;
    } else {
      lines.push({
        kind: "added",
        text: afterLines[newIndex] as string,
        oldLineNumber: null,
        newLineNumber: newIndex + 1,
      });
      addedCount += 1;
      newIndex += 1;
    }
  }

  while (oldIndex < oldCount) {
    lines.push({
      kind: "removed",
      text: beforeLines[oldIndex] as string,
      oldLineNumber: oldIndex + 1,
      newLineNumber: null,
    });
    removedCount += 1;
    oldIndex += 1;
  }

  while (newIndex < newCount) {
    lines.push({
      kind: "added",
      text: afterLines[newIndex] as string,
      oldLineNumber: null,
      newLineNumber: newIndex + 1,
    });
    addedCount += 1;
    newIndex += 1;
  }

  return { lines, truncated, addedCount, removedCount };
}

export interface SideBySideRow {
  /** Canonical side (`null` when the row is purely an addition). */
  readonly left: DiffLine | null;
  /** Proposed side (`null` when the row is purely a removal). */
  readonly right: DiffLine | null;
}

/**
 * Pairs a unified diff into side-by-side rows: adjacent removals/additions share one row,
 * while context lines span both columns.
 */
export function buildSideBySideRows(lines: readonly DiffLine[]): readonly SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] as DiffLine;
    if (line.kind === "context") {
      rows.push({ left: line, right: line });
      index += 1;
      continue;
    }

    const removed: DiffLine[] = [];
    while (index < lines.length && (lines[index] as DiffLine).kind === "removed") {
      removed.push(lines[index] as DiffLine);
      index += 1;
    }
    const added: DiffLine[] = [];
    while (index < lines.length && (lines[index] as DiffLine).kind === "added") {
      added.push(lines[index] as DiffLine);
      index += 1;
    }

    const pairCount = Math.max(removed.length, added.length);
    for (let pair = 0; pair < pairCount; pair += 1) {
      rows.push({
        left: removed[pair] ?? null,
        right: added[pair] ?? null,
      });
    }
  }

  return rows;
}

export type FrontmatterChangeKind = "added" | "removed" | "changed";

export interface FrontmatterChange {
  readonly key: string;
  readonly kind: FrontmatterChangeKind;
  readonly before: string | null;
  readonly after: string | null;
}

/** Deterministic frontmatter delta: canonical key order first, then net-new keys. */
export function summarizeFrontmatterChanges(
  before: FrontmatterDocument,
  after: FrontmatterDocument,
): readonly FrontmatterChange[] {
  const changes: FrontmatterChange[] = [];
  for (const key of Object.keys(before.fields)) {
    const beforeValue = before.fields[key] as string;
    if (!(key in after.fields)) {
      changes.push({ key, kind: "removed", before: beforeValue, after: null });
    } else if ((after.fields[key] as string) !== beforeValue) {
      changes.push({
        key,
        kind: "changed",
        before: beforeValue,
        after: after.fields[key] as string,
      });
    }
  }
  for (const key of Object.keys(after.fields)) {
    if (!(key in before.fields)) {
      changes.push({ key, kind: "added", before: null, after: after.fields[key] as string });
    }
  }
  return changes;
}

/** Folds a possibly multi-line frontmatter value into one readable summary line. */
export function formatFrontmatterValue(value: string | null): string {
  if (value === null) {
    return "";
  }
  const folded = value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ");
  return folded;
}

const PROPERTY_KEY_LABELS: Readonly<Record<string, string>> = {
  status: "Status",
  delivery: "Delivery",
  type: "Type",
  owners: "Owners",
  scopes: "Scopes",
  links: "Connections",
  invariants: "Parameters",
  needs_review: "Review flag",
  "needs-review": "Review flag",
  "governance-zone": "Governance",
  governance_zone: "Governance",
};

function formatPropertyKeyLabel(key: string): string {
  return PROPERTY_KEY_LABELS[key] ?? humanizeInvariantKey(key);
}

function formatScopeShort(rawScope: string): string {
  const colon = rawScope.indexOf(":");
  if (colon > 0) {
    return rawScope.slice(colon + 1);
  }
  return rawScope;
}

function formatLinksValueHuman(rawValue: string, catalogIndex?: NodeTitleIndex): string {
  const targets: string[] = [];
  for (const line of rawValue.split("\n")) {
    const bullet = /^-\s*(.+)$/u.exec(line.trim());
    if (!bullet?.[1]) {
      continue;
    }
    const rawTarget = stripYamlQuotes(bullet[1]);
    if (/^(?:linear|github|jira|wizwork):\/\//iu.test(rawTarget)) {
      targets.push(formatExternalWorkRef(rawTarget));
    } else {
      targets.push(resolveNodeTitle(rawTarget, catalogIndex).replace(/`([^`]+)`/gu, "$1"));
    }
  }
  if (targets.length === 0) {
    return "Updated";
  }
  if (targets.length <= 2) {
    return targets.join(", ");
  }
  return `${targets.slice(0, 2).join(", ")} +${targets.length - 2}`;
}

function parseInvariantEntriesMap(rawValue: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawValue) {
    return map;
  }
  for (const line of rawValue.trim().split("\n")) {
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/u.exec(line.trim());
    if (kv?.[1] && kv[2]) {
      map.set(kv[1], stripYamlQuotes(kv[2].replace(/^\[|\]$/gu, "").trim()));
    }
  }
  return map;
}

function summarizeChangedInvariantsSummary(
  propertyLabel: string,
  beforeRaw: string,
  afterRaw: string,
): string | null {
  const beforeMap = parseInvariantEntriesMap(beforeRaw);
  const afterMap = parseInvariantEntriesMap(afterRaw);
  const allKeys = [...new Set([...beforeMap.keys(), ...afterMap.keys()])];
  const diffs: string[] = [];
  for (const key of allKeys) {
    const bVal = beforeMap.get(key);
    const aVal = afterMap.get(key);
    if (bVal === aVal) {
      continue;
    }
    const label = humanizeInvariantKey(key);
    if (bVal !== undefined && aVal !== undefined) {
      diffs.push(`${label}: ${bVal} → ${aVal}`);
    } else if (aVal !== undefined) {
      diffs.push(`+${label}: ${aVal}`);
    } else if (bVal !== undefined) {
      diffs.push(`−${label}`);
    }
  }
  if (diffs.length === 0) {
    return null;
  }
  const head = diffs.slice(0, 2).join(", ");
  return `${propertyLabel}: ${head}${diffs.length > 2 ? ` +${diffs.length - 2}` : ""}`;
}

function formatInvariantsValueHuman(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed === "{}" || trimmed.length === 0) {
    return "None";
  }
  const pairs: string[] = [];
  for (const line of trimmed.split("\n")) {
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/u.exec(line.trim());
    if (kv?.[1] && kv[2]) {
      const cleanVal = kv[2].replace(/^\[|\]$/gu, "").trim();
      pairs.push(`${humanizeInvariantKey(kv[1])} = ${cleanVal}`);
    }
  }
  if (pairs.length === 0) {
    return "Updated";
  }
  return pairs.slice(0, 2).join(", ") + (pairs.length > 2 ? ` +${pairs.length - 2}` : "");
}

/** Formats a single frontmatter field value into plain-English prose (zero raw YAML syntax). */
export function formatHumanPropertyValue(
  key: string,
  rawValue: string | null,
  catalogIndex?: NodeTitleIndex,
): string {
  if (rawValue === null) {
    return "";
  }
  const unquoted = stripYamlQuotes(rawValue);
  if (key === "status" && (EPISTEMIC_STATUSES as readonly string[]).includes(unquoted)) {
    return describeCertification(unquoted as EpistemicStatus).label;
  }
  if (key === "delivery" && (DELIVERY_STATES as readonly string[]).includes(unquoted)) {
    return describeDelivery(unquoted as DeliveryState)?.label ?? unquoted;
  }
  if (key === "type" && (NODE_TYPES as readonly string[]).includes(unquoted)) {
    return formatNodeTypeLabel(unquoted as NodeType);
  }
  if (key === "needs_review" || key === "needs-review") {
    return unquoted === "true" ? "Flagged for review" : "Clear";
  }
  if (key === "owners") {
    const owners = parseYamlStringList(rawValue);
    return owners.length > 0 ? owners.join(", ") : "Unassigned";
  }
  if (key === "scopes") {
    const scopes = parseYamlStringList(rawValue).map(formatScopeShort);
    if (scopes.length === 0) return "None";
    return scopes.length <= 3
      ? scopes.join(", ")
      : `${scopes.slice(0, 2).join(", ")} +${scopes.length - 2}`;
  }
  if (key === "links") {
    return formatLinksValueHuman(rawValue, catalogIndex);
  }
  if (key === "invariants") {
    return formatInvariantsValueHuman(rawValue);
  }

  // Generic scalar or list fallback without YAML dashes/brackets
  const listCandidates = parseYamlStringList(rawValue);
  if (rawValue.includes("\n") || (unquoted.startsWith("[") && unquoted.endsWith("]"))) {
    return listCandidates.join(", ");
  }
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/u.test(unquoted)) {
    const spaced = unquoted.replace(/-/gu, " ");
    return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
  }
  return unquoted;
}

export interface HumanPropertyDelta {
  readonly key: string;
  readonly kind: FrontmatterChangeKind;
  readonly propertyLabel: string;
  readonly beforeLabel: string | null;
  readonly afterLabel: string | null;
  /** Complete human badge copy, e.g. `"Delivery: In progress → Shipped"`. */
  readonly summary: string;
  readonly tone: BadgeTone;
}

function deltaToneForChange(
  key: string,
  kind: FrontmatterChangeKind,
  afterRaw: string | null,
  isCreate = false,
): BadgeTone {
  if (kind === "removed") {
    return "muted";
  }
  const cleanAfter = afterRaw ? stripYamlQuotes(afterRaw) : "";
  if (key === "delivery" && (DELIVERY_STATES as readonly string[]).includes(cleanAfter)) {
    return describeDelivery(cleanAfter as DeliveryState)?.tone ?? "active";
  }
  if (key === "status" && (EPISTEMIC_STATUSES as readonly string[]).includes(cleanAfter)) {
    return describeCertification(cleanAfter as EpistemicStatus).tone;
  }
  if ((key === "needs_review" || key === "needs-review") && cleanAfter === "true") {
    return "caution";
  }
  if (isCreate) {
    return "muted";
  }
  return kind === "added" ? "certified" : "active";
}

/**
 * Produces readable human delta badges (`Delivery: In progress → Shipped`,
 * `Status: Draft → Active truth`) instead of raw YAML lines.
 * For net-new `create-node` items, suppresses the internal `id` slug so only
 * meaningful human properties appear.
 */
export function summarizeHumanPropertyDeltas(
  before: FrontmatterDocument,
  after: FrontmatterDocument,
  options: { readonly isCreate?: boolean; readonly catalogIndex?: NodeTitleIndex } = {},
): readonly HumanPropertyDelta[] {
  const rawChanges = summarizeFrontmatterChanges(before, after);
  const deltas: HumanPropertyDelta[] = [];

  for (const change of rawChanges) {
    if (options.isCreate && change.key === "id") {
      continue;
    }
    // Skip empty `{}` / `[]` additions on net-new nodes so the brief stays calm.
    if (
      options.isCreate &&
      change.kind === "added" &&
      (change.after === "{}" || change.after === "[]" || change.after === "")
    ) {
      continue;
    }

    const propertyLabel = formatPropertyKeyLabel(change.key);
    const beforeLabel =
      change.before !== null
        ? formatHumanPropertyValue(change.key, change.before, options.catalogIndex)
        : null;
    const afterLabel =
      change.after !== null
        ? formatHumanPropertyValue(change.key, change.after, options.catalogIndex)
        : null;

    let summary: string;
    if (change.kind === "changed") {
      const compactInvariants =
        change.key === "invariants" && change.before !== null && change.after !== null
          ? summarizeChangedInvariantsSummary(propertyLabel, change.before, change.after)
          : null;
      summary =
        compactInvariants ??
        `${propertyLabel}: ${beforeLabel || "Unset"} → ${afterLabel || "Unset"}`;
    } else if (change.kind === "added") {
      summary = `${propertyLabel}: ${afterLabel || "Set"}`;
    } else {
      summary = `${propertyLabel}: ${beforeLabel || "Set"} → Removed`;
    }

    deltas.push({
      key: change.key,
      kind: change.kind,
      propertyLabel,
      beforeLabel,
      afterLabel,
      summary,
      tone: deltaToneForChange(change.key, change.kind, change.after, Boolean(options.isCreate)),
    });
  }

  return deltas;
}

// ============================================================================
// Word-Level Inline Diff (In-Place Hunk Reviewer — `WOS-28`)
// ============================================================================

/**
 * Hard token ceiling per side. In-place hunks word-diff one paragraph pair at a time,
 * so this only guards a pathological single-paragraph rewrite from freezing the reader.
 */
export const DEFAULT_WORD_DIFF_MAX_TOKENS = 800;

/** Secondary guard on LCS DP memory (`beforeTokens * afterTokens` cells). */
const MAX_WORD_DIFF_CELLS = 1_000_000;

/**
 * Lossless word tokenizer: every token is either a whitespace run or a non-whitespace run,
 * so `tokenizeWords(text).join("") === text` always holds.
 */
export function tokenizeWords(text: string): readonly string[] {
  return text.match(/\s+|\S+/gu) ?? [];
}

export type InlineDiffSegmentKind = "context" | "added" | "removed";

export interface InlineDiffSegment {
  readonly kind: InlineDiffSegmentKind;
  readonly text: string;
}

export interface WordDiff {
  readonly segments: readonly InlineDiffSegment[];
  readonly addedWords: number;
  readonly removedWords: number;
  readonly truncated: boolean;
}

type SequenceOpKind = "equal" | "insert" | "delete";

interface SequenceOp {
  readonly kind: SequenceOpKind;
  readonly beforeIndex: number;
  readonly afterIndex: number;
}

/**
 * Classic LCS opcode walk over two generic sequences. Bounded by the caller so the DP table
 * can never grow without limit. Returns `equal` / `delete` / `insert` ops in emission order.
 */
function lcsSequenceOps<T>(
  before: readonly T[],
  after: readonly T[],
  equal: (left: T, right: T) => boolean,
): readonly SequenceOp[] {
  const oldCount = before.length;
  const newCount = after.length;
  const width = newCount + 1;
  const table = new Int32Array((oldCount + 1) * width);

  for (let oldIndex = oldCount - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newCount - 1; newIndex >= 0; newIndex -= 1) {
      const cell = oldIndex * width + newIndex;
      if (equal(before[oldIndex], after[newIndex])) {
        table[cell] = table[(oldIndex + 1) * width + (newIndex + 1)] + 1;
      } else {
        const down = table[(oldIndex + 1) * width + newIndex];
        const right = table[oldIndex * width + (newIndex + 1)];
        table[cell] = down >= right ? down : right;
      }
    }
  }

  const ops: SequenceOp[] = [];
  let oldIndex = 0;
  let newIndex = 0;

  while (oldIndex < oldCount && newIndex < newCount) {
    if (equal(before[oldIndex], after[newIndex])) {
      ops.push({ kind: "equal", beforeIndex: oldIndex, afterIndex: newIndex });
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    const down = table[(oldIndex + 1) * width + newIndex];
    const right = table[oldIndex * width + (newIndex + 1)];
    if (down >= right) {
      ops.push({ kind: "delete", beforeIndex: oldIndex, afterIndex: -1 });
      oldIndex += 1;
    } else {
      ops.push({ kind: "insert", beforeIndex: -1, afterIndex: newIndex });
      newIndex += 1;
    }
  }
  while (oldIndex < oldCount) {
    ops.push({ kind: "delete", beforeIndex: oldIndex, afterIndex: -1 });
    oldIndex += 1;
  }
  while (newIndex < newCount) {
    ops.push({ kind: "insert", beforeIndex: -1, afterIndex: newIndex });
    newIndex += 1;
  }

  return ops;
}

function isWhitespaceToken(token: string): boolean {
  return /^\s+$/u.test(token);
}

function buildSegments(
  entries: readonly { readonly kind: InlineDiffSegmentKind; readonly text: string }[],
): readonly InlineDiffSegment[] {
  const segments: InlineDiffSegment[] = [];
  for (const entry of entries) {
    if (entry.text.length === 0) {
      continue;
    }
    const last = segments[segments.length - 1];
    if (last !== undefined && last.kind === entry.kind) {
      segments[segments.length - 1] = { kind: entry.kind, text: last.text + entry.text };
    } else {
      segments.push({ kind: entry.kind, text: entry.text });
    }
  }
  return segments;
}

export interface DiffWordsOptions {
  readonly maxTokens?: number;
}

/**
 * Word-level diff for one prose block: exact removed words (`removed`) and added words
 * (`added`) interleaved with whitespace-preserving `context`, so an inline renderer can emit
 * `<del>` / `<ins>` without dumping raw YAML frontmatter.
 */
export function diffWords(
  before: string,
  after: string,
  options: DiffWordsOptions = {},
): WordDiff {
  const maxTokens = options.maxTokens ?? DEFAULT_WORD_DIFF_MAX_TOKENS;
  const beforeAll = tokenizeWords(before);
  const afterAll = tokenizeWords(after);
  const truncated = beforeAll.length > maxTokens || afterAll.length > maxTokens;
  const beforeTokens = truncated ? beforeAll.slice(0, maxTokens) : beforeAll;
  const afterTokens = truncated ? afterAll.slice(0, maxTokens) : afterAll;

  // Whole-block replacement fallback keeps DP memory bounded on adversarial input.
  if (beforeTokens.length * afterTokens.length > MAX_WORD_DIFF_CELLS) {
    const entries: { kind: InlineDiffSegmentKind; text: string }[] = [];
    if (before.length > 0) entries.push({ kind: "removed", text: before });
    if (after.length > 0) entries.push({ kind: "added", text: after });
    return {
      segments: buildSegments(entries),
      addedWords: afterTokens.filter((token) => !isWhitespaceToken(token)).length,
      removedWords: beforeTokens.filter((token) => !isWhitespaceToken(token)).length,
      truncated: true,
    };
  }

  const ops = lcsSequenceOps(beforeTokens, afterTokens, (left, right) => left === right);
  const entries: { kind: InlineDiffSegmentKind; text: string }[] = [];
  let addedWords = 0;
  let removedWords = 0;

  for (const op of ops) {
    if (op.kind === "equal") {
      entries.push({ kind: "context", text: beforeTokens[op.beforeIndex] ?? "" });
    } else if (op.kind === "delete") {
      const token = beforeTokens[op.beforeIndex] ?? "";
      entries.push({ kind: "removed", text: token });
      if (!isWhitespaceToken(token)) {
        removedWords += 1;
      }
    } else {
      const token = afterTokens[op.afterIndex] ?? "";
      entries.push({ kind: "added", text: token });
      if (!isWhitespaceToken(token)) {
        addedWords += 1;
      }
    }
  }

  return { segments: buildSegments(entries), addedWords, removedWords, truncated };
}

export interface ProseDiffBlock {
  readonly kind: "context" | "changed";
  readonly beforeText: string;
  readonly afterText: string;
  /** Word-level segments for `changed` blocks; empty for untouched `context` blocks. */
  readonly segments: readonly InlineDiffSegment[];
}

export interface ProseDiff {
  readonly blocks: readonly ProseDiffBlock[];
  readonly addedWords: number;
  readonly removedWords: number;
  readonly truncated: boolean;
}

/** Splits prose into blank-line-delimited paragraphs (trailing/leading blank lines dropped). */
export function splitProseParagraphs(text: string): readonly string[] {
  const normalized = normalizeNewlines(text).trim();
  if (normalized.length === 0) {
    return [];
  }
  return normalized
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/**
 * Two-level in-place prose diff: paragraph LCS first, then word-level diff inside each changed
 * paragraph pair. Keeps untouched context readable instead of emitting one giant inline delta.
 */
export function diffProse(before: string, after: string): ProseDiff {
  const beforeParagraphs = splitProseParagraphs(before);
  const afterParagraphs = splitProseParagraphs(after);
  const ops = lcsSequenceOps(beforeParagraphs, afterParagraphs, (left, right) => left === right);

  const blocks: ProseDiffBlock[] = [];
  let addedWords = 0;
  let removedWords = 0;
  let truncated = false;

  let pendingRemoved: string[] = [];
  let pendingAdded: string[] = [];

  const flushPending = (): void => {
    if (pendingRemoved.length === 0 && pendingAdded.length === 0) {
      return;
    }
    const pairCount = Math.max(pendingRemoved.length, pendingAdded.length);
    for (let pair = 0; pair < pairCount; pair += 1) {
      const beforeText = pendingRemoved[pair] ?? "";
      const afterText = pendingAdded[pair] ?? "";
      const wordDiff = diffWords(beforeText, afterText);
      addedWords += wordDiff.addedWords;
      removedWords += wordDiff.removedWords;
      truncated = truncated || wordDiff.truncated;
      blocks.push({
        kind: "changed",
        beforeText,
        afterText,
        segments: wordDiff.segments,
      });
    }
    pendingRemoved = [];
    pendingAdded = [];
  };

  for (const op of ops) {
    if (op.kind === "equal") {
      flushPending();
      const paragraph = beforeParagraphs[op.beforeIndex] ?? "";
      blocks.push({
        kind: "context",
        beforeText: paragraph,
        afterText: paragraph,
        segments: [],
      });
    } else if (op.kind === "delete") {
      pendingRemoved.push(beforeParagraphs[op.beforeIndex] ?? "");
    } else {
      pendingAdded.push(afterParagraphs[op.afterIndex] ?? "");
    }
  }
  flushPending();

  return { blocks, addedWords, removedWords, truncated };
}

// ============================================================================
// Sprint 3 Section-Anchored Hunk Placement (`WOS-39`)
// ============================================================================

export interface DocumentH2SectionSlice {
  /** `null` for pre-heading prose above the first `##` section; `"sec-..."` for a `##` section. */
  readonly anchorId: string | null;
  readonly headingText: string | null;
  readonly normalizedHeadingKey: string | null;
  readonly contentFingerprint: string;
}

/**
 * Partitions a Markdown document (or body) into its pre-heading preamble (`anchorId: null`)
 * and top-level `##` sections using the exact `parseRichMarkdownBlocks` + `slugifySectionAnchor`
 * ordinal rules from `RichMarkdownArticle` (`WOS-39`).
 */
export function partitionMarkdownByH2Sections(
  markdownOrBody: string,
): readonly DocumentH2SectionSlice[] {
  const { body } = parseFrontmatter(markdownOrBody);
  const blocks = parseRichMarkdownBlocks(body, { stripLeadingH1: true });
  const slices: DocumentH2SectionSlice[] = [];

  let currentAnchorId: string | null = null;
  let currentHeadingText: string | null = null;
  let currentNormalizedKey: string | null = null;
  let currentParts: string[] = [];
  let headingOrdinal = 0;

  const flushCurrent = (): void => {
    if (currentAnchorId === null && currentParts.length === 0) {
      return;
    }
    slices.push({
      anchorId: currentAnchorId,
      headingText: currentHeadingText,
      normalizedHeadingKey: currentNormalizedKey,
      contentFingerprint: currentParts.join("\n---\n"),
    });
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      const anchorId = slugifySectionAnchor(block.text, headingOrdinal);
      headingOrdinal += 1;

      if (block.level <= 2) {
        flushCurrent();
        currentAnchorId = anchorId;
        currentHeadingText = block.text;
        currentNormalizedKey = stripMarkdownInlineFormatting(block.text).toLowerCase();
        currentParts = [`h${block.level}:${block.text.trim()}`];
        continue;
      }

      currentParts.push(`h${block.level}:${block.text.trim()}`);
      continue;
    }

    currentParts.push(JSON.stringify(block));
  }

  flushCurrent();
  return slices;
}

/**
 * Computes the target `##` section `anchorId` on `beforeMarkdown` for a `patch-node` diff:
 * - Returns `null` (top of article) when only YAML frontmatter changed, when pre-heading prose
 *   before the first `##` heading changed, or when `beforeMarkdown` has zero `##` sections.
 * - Otherwise returns the deterministic `sec-<ordinal>-<slug>` of the modified `##` section
 *   on `beforeMarkdown` so `AtlasReaderPane` mounts the hunk inline under that section (`WOS-39`).
 */
export function computePatchSectionAnchorId(
  beforeMarkdown: string,
  afterMarkdown: string,
): string | null {
  if (beforeMarkdown.trim().length === 0) {
    return null;
  }

  const beforeSlices = partitionMarkdownByH2Sections(beforeMarkdown);
  const afterSlices = partitionMarkdownByH2Sections(afterMarkdown);

  const beforePreamble = beforeSlices.find((s) => s.anchorId === null)?.contentFingerprint ?? "";
  const afterPreamble = afterSlices.find((s) => s.anchorId === null)?.contentFingerprint ?? "";

  // Pre-heading lead text changed -> anchor at top of article (`null`)
  if (beforePreamble !== afterPreamble) {
    return null;
  }

  const beforeH2 = beforeSlices.filter((s) => s.anchorId !== null);
  const afterH2 = afterSlices.filter((s) => s.anchorId !== null);

  if (beforeH2.length === 0) {
    return null;
  }

  // Frontmatter-only (or stripped `# H1`-only) update with identical `##` sections -> top of article (`null`)
  if (
    beforeH2.length === afterH2.length &&
    beforeH2.every((sec, idx) => sec.contentFingerprint === afterH2[idx]?.contentFingerprint)
  ) {
    return null;
  }

  const sharedLen = Math.min(beforeH2.length, afterH2.length);
  for (let idx = 0; idx < sharedLen; idx += 1) {
    const bSec = beforeH2[idx]!;
    const aSec = afterH2[idx]!;
    if (bSec.contentFingerprint !== aSec.contentFingerprint) {
      // If a brand-new section was inserted immediately before `bSec` while `bSec` shifted right unchanged,
      // anchor under the preceding section (`idx - 1`) when present, else `bSec`.
      if (
        bSec.normalizedHeadingKey !== aSec.normalizedHeadingKey &&
        afterH2[idx + 1]?.contentFingerprint === bSec.contentFingerprint
      ) {
        return idx > 0 ? beforeH2[idx - 1]!.anchorId : bSec.anchorId;
      }
      return bSec.anchorId;
    }
  }

  // All existing `##` sections matched and a new `##` section was appended at the end
  return beforeH2[beforeH2.length - 1]!.anchorId;
}

/**
 * Resolves the target `##` section `anchorId` (`"sec-..."` or `null` for top of article) for
 * any `InboxProposalItem` (`WOS-39`).
 */
export function resolveProposalSectionAnchorId(
  item: Pick<InboxProposalItem, "proposal" | "currentTargetNode">,
  canonicalMarkdownOverride?: string | null,
): string | null {
  if (item.proposal.operation !== "patch-node") {
    return null;
  }
  const beforeRaw = canonicalMarkdownOverride ?? item.currentTargetNode?.rawMarkdown ?? "";
  if (beforeRaw.trim().length === 0) {
    return null;
  }
  return computePatchSectionAnchorId(beforeRaw, item.proposal.proposedMarkdown);
}

// ============================================================================
// Sprint 4 Readable Proposal Review (`D007`, `WOS-44` contracts / `WOS-47`)
// ============================================================================

/** How a single changed prose unit moved relative to the canonical document. */
export type ReadableProseChangeKind = "rewritten" | "added" | "removed";

/**
 * One human-readable unit of prose change. `inlineWordDiff` is `true` only when the paragraph is
 * *otherwise identical* and `<= MAX_INLINE_WORD_DIFF_CHANGED_WORDS` words (`<= 18%` of the
 * paragraph) moved, so rewritten paragraphs always render as clean prose (`D007`, `WOS-44`).
 */
export interface ReadableProseParagraph {
  readonly changeKind: ReadableProseChangeKind;
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  /** Word-level segments for `inlineWordDiff` paragraphs; empty for clean prose. */
  readonly segments: readonly InlineDiffSegment[];
  readonly changedWordCount: number;
  readonly totalWordCount: number;
  readonly inlineWordDiff: boolean;
  readonly headingLevel: 2 | 3 | 4 | null;
}

const PROSE_HEADING_LINE_RE = /^\s*(#{1,6})\s+(.*)$/u;

function clampProseHeadingLevel(level: number): 2 | 3 | 4 {
  return Math.min(4, Math.max(2, level)) as 2 | 3 | 4;
}

/**
 * Splits a changed block into heading lines and body chunks so each chunk can be rendered with
 * normal prose typography instead of leaking literal `###` markers (`WOS-39` / `WOS-47`).
 */
export function splitLinesPreservingHeadingChunks(text: string): readonly string[] {
  const lines = text.split(/\r?\n/u);
  const chunks: string[] = [];
  let bodyBuffer: string[] = [];

  const flushBody = (): void => {
    if (bodyBuffer.length > 0) {
      chunks.push(bodyBuffer.join("\n").trim());
      bodyBuffer = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      flushBody();
      continue;
    }
    if (PROSE_HEADING_LINE_RE.test(trimmed)) {
      flushBody();
      chunks.push(trimmed);
    } else {
      bodyBuffer.push(rawLine);
    }
  }
  flushBody();
  return chunks.filter((chunk) => chunk.length > 0);
}

interface ReadableProseSubblock {
  readonly beforeText: string;
  readonly afterText: string;
  readonly segments: readonly InlineDiffSegment[];
  readonly headingLevel: 2 | 3 | 4 | null;
}

const MAX_PROSE_SUBBLOCK_DEPTH = 8;

function expandChangedProseBlock(
  block: ProseDiffBlock,
  depth = 0,
): readonly ReadableProseSubblock[] {
  const { beforeText, afterText, segments } = block;
  const hasHeading = /^\s*#{1,6}\s+/mu.test(beforeText) || /^\s*#{1,6}\s+/mu.test(afterText);
  if (!hasHeading) {
    return [{ beforeText, afterText, segments, headingLevel: null }];
  }

  const beforeSingleLine = !beforeText.trim().includes("\n");
  const afterSingleLine = !afterText.trim().includes("\n");
  const beforeHeading = beforeSingleLine ? PROSE_HEADING_LINE_RE.exec(beforeText.trim()) : null;
  const afterHeading = afterSingleLine ? PROSE_HEADING_LINE_RE.exec(afterText.trim()) : null;

  if (
    (beforeHeading !== null && (afterHeading !== null || afterText.trim().length === 0)) ||
    (afterHeading !== null && beforeText.trim().length === 0)
  ) {
    const headingLevel = clampProseHeadingLevel(
      (afterHeading?.[1] ?? beforeHeading?.[1] ?? "###").length,
    );
    const wordDiff = diffWords(beforeHeading?.[2] ?? "", afterHeading?.[2] ?? "");
    return [
      {
        beforeText: (beforeHeading?.[2] ?? "").trim(),
        afterText: (afterHeading?.[2] ?? "").trim(),
        segments: wordDiff.segments,
        headingLevel,
      },
    ];
  }

  const beforeChunks = splitLinesPreservingHeadingChunks(beforeText).join("\n\n");
  const afterChunks = splitLinesPreservingHeadingChunks(afterText).join("\n\n");
  // Re-chunking must actually make progress (one side is a heading line, the other is not), or
  // recursion on an identical pair would never terminate.
  if (
    depth >= MAX_PROSE_SUBBLOCK_DEPTH ||
    (beforeChunks === beforeText && afterChunks === afterText)
  ) {
    return [{ beforeText, afterText, segments, headingLevel: null }];
  }
  const subDiff = diffProse(beforeChunks, afterChunks);
  const out: ReadableProseSubblock[] = [];
  for (const sub of subDiff.blocks) {
    if (sub.kind !== "changed") {
      continue;
    }
    out.push(...expandChangedProseBlock(sub, depth + 1));
  }
  return out;
}

/** Counts whitespace-delimited words in a Markdown fragment. */
export function countProseWords(text: string): number {
  let total = 0;
  for (const token of tokenizeWords(text)) {
    if (!isWhitespaceToken(token)) {
      total += 1;
    }
  }
  return total;
}

function countChangedWordsIn(segments: readonly InlineDiffSegment[]): number {
  let total = 0;
  for (const segment of segments) {
    if (segment.kind === "context") {
      continue;
    }
    total += countProseWords(segment.text);
  }
  return total;
}

/**
 * Turns a before/after prose pair into clean human-readable units: rewritten paragraphs keep
 * word-level highlights only when the change is genuinely tiny, everything else stays prose.
 */
export function buildReadableProseParagraphs(
  beforeMarkdown: string,
  afterMarkdown: string,
): readonly ReadableProseParagraph[] {
  const prose = diffProse(beforeMarkdown, afterMarkdown);
  const paragraphs: ReadableProseParagraph[] = [];

  for (const block of prose.blocks) {
    if (block.kind !== "changed") {
      continue;
    }
    for (const sub of expandChangedProseBlock(block)) {
      const beforeText = sub.beforeText.trim();
      const afterText = sub.afterText.trim();
      if (beforeText.length === 0 && afterText.length === 0) {
        continue;
      }
      const changeKind: ReadableProseChangeKind =
        beforeText.length === 0 ? "added" : afterText.length === 0 ? "removed" : "rewritten";
      const changedWordCount = countChangedWordsIn(sub.segments);
      const totalWordCount = Math.max(countProseWords(beforeText), countProseWords(afterText));
      const inlineWordDiff =
        changeKind === "rewritten" &&
        shouldRenderInlineWordDiff({ changedWordCount, totalWordCount });
      paragraphs.push({
        changeKind,
        beforeMarkdown: beforeText,
        afterMarkdown: afterText,
        segments: inlineWordDiff ? sub.segments : [],
        changedWordCount,
        totalWordCount,
        inlineWordDiff,
        headingLevel: sub.headingLevel,
      });
    }
  }

  return paragraphs;
}

/**
 * Consecutive changed paragraphs collapsed into one comparison unit, so `Before & after` shows
 * "Current text" against "Proposed text" for exactly the region that moved (`WOS-47`).
 */
export interface ProseChangeGroup {
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly changedParagraphCount: number;
}

export function buildProseChangeGroups(
  beforeMarkdown: string,
  afterMarkdown: string,
): readonly ProseChangeGroup[] {
  const prose = diffProse(beforeMarkdown, afterMarkdown);
  const groups: ProseChangeGroup[] = [];
  let beforeParts: string[] = [];
  let afterParts: string[] = [];
  let changedParagraphCount = 0;

  const flush = (): void => {
    if (changedParagraphCount === 0) {
      return;
    }
    groups.push({
      beforeMarkdown: beforeParts.join("\n\n"),
      afterMarkdown: afterParts.join("\n\n"),
      changedParagraphCount,
    });
    beforeParts = [];
    afterParts = [];
    changedParagraphCount = 0;
  };

  for (const block of prose.blocks) {
    if (block.kind === "context") {
      flush();
      continue;
    }
    const beforeText = block.beforeText.trim();
    const afterText = block.afterText.trim();
    if (beforeText.length > 0) {
      beforeParts.push(beforeText);
    }
    if (afterText.length > 0) {
      afterParts.push(afterText);
    }
    changedParagraphCount += 1;
  }
  flush();
  return groups;
}

/**
 * Structured facts for the Plain-English Change Summary (`WOS-47`). The component layer formats
 * these with view-scoped message templates so English and Chinese stay in sync.
 */
export interface ProposalChangeFacts {
  readonly operation: ProposalOperation;
  readonly rewrittenParagraphCount: number;
  readonly addedParagraphCount: number;
  readonly removedParagraphCount: number;
  readonly propertyChangeCount: number;
  readonly changedWordCount: number;
  /** Plain 1-sentence "why" (proposal `plainSummary`, else the rationale's first sentence). */
  readonly reason: string | null;
}

export interface DescribeProposalChangeInput {
  readonly operation: ProposalOperation;
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly propertyChangeCount?: number;
  readonly plainSummary?: string | null;
  readonly rationale?: string | null;
}

/** Strips heading marks, rules, blockquotes, and bullets so no raw Markdown reaches the summary. */
export function toPlainSummaryText(raw: string): string {
  return stripMarkdownInlineFormatting(
    raw
      .replace(/^\s*---+\s*$/gmu, "")
      .replace(/^\s*(?:>\s*)+/gmu, "")
      .replace(/^\s*#{1,6}\s+/gmu, "")
      .replace(/^\s*[-*+]\s+/gmu, ""),
  );
}

const DETERMINISTIC_SUMMARY_LEAD_RE =
  /^(?:Adds a new [^"]+\s+document\s+"[^"]+"\.|Updates\s+"[^"]+"(?:\s*\([^)]*\))?\.|Replaces an earlier ruling with\s+"[^"]+"(?:\s*\([^)]*\))?\.|Flags\s+"[^"]+"\s+for human review[^.]*\.|Archives\s+"[^"]+"[^.]*\.)\s*/iu;

/**
 * Returns the first complete plain-English sentence with **zero** mid-sentence clipping
 * (`D010`, `proposal_summary_mid_sentence_truncation: false`).
 *
 * The retired `220`-char `…` clamp used to cut rationales mid-word, which made the review brief
 * unreadable for exactly the proposals that mattered most.
 */
function firstPlainSentence(
  raw: string | null | undefined,
  options?: { readonly stripDeterministicLead?: boolean },
): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  let plain = toPlainSummaryText(raw);
  if (options?.stripDeterministicLead) {
    plain = plain.replace(DETERMINISTIC_SUMMARY_LEAD_RE, "").trim();
  }
  if (plain.length === 0) {
    return null;
  }
  const sentence = (
    /^(.+?(?:[.!?।॥؟](?=\s+[\p{Lu}\p{Lo}"'(0-9]|$)|[。！？]))/u.exec(plain)?.[1] ?? plain
  ).trim();
  return sentence.length > 0 ? sentence : null;
}

export function describeProposalChange(
  input: DescribeProposalChangeInput,
): ProposalChangeFacts {
  const beforeBody = parseFrontmatter(input.beforeMarkdown).body;
  const afterBody = parseFrontmatter(input.afterMarkdown).body;
  const paragraphs = buildReadableProseParagraphs(beforeBody, afterBody);

  let rewrittenParagraphCount = 0;
  let addedParagraphCount = 0;
  let removedParagraphCount = 0;
  let changedWordCount = 0;
  for (const paragraph of paragraphs) {
    changedWordCount += paragraph.changedWordCount;
    if (paragraph.changeKind === "rewritten") {
      rewrittenParagraphCount += 1;
    } else if (paragraph.changeKind === "added") {
      addedParagraphCount += 1;
    } else {
      removedParagraphCount += 1;
    }
  }

  const reason =
    firstPlainSentence(input.plainSummary, { stripDeterministicLead: true }) ??
    firstPlainSentence(input.rationale);

  return {
    operation: input.operation,
    rewrittenParagraphCount,
    addedParagraphCount,
    removedParagraphCount,
    propertyChangeCount: Math.max(0, input.propertyChangeCount ?? 0),
    changedWordCount,
    reason,
  };
}

// ============================================================================
// Uncut 4-Part Human Review Brief (`D010`, `WOS-63` / `WOS-66`)
// ============================================================================

export interface ResolveProposalHumanBriefInput {
  readonly item: InboxProposalItem;
  /** Human-readable target title resolved by `labels.ts` (sharpens the deterministic brief). */
  readonly title?: string | null;
}

/** Strips tool tags / em dashes and collapses whitespace inside one brief field. */
function normalizeBriefField(raw: string): string {
  return stripCaptureProvenanceFooter(raw)
    .replace(/\s*\u2014\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
}

function sanitizeProposalHumanBrief(brief: ProposalHumanBrief): ProposalHumanBrief | null {
  if (!isProposalEscalationKind(brief.escalationKind)) {
    return null;
  }
  // Host payloads are untrusted data: a partial brief falls back to deterministic synthesis.
  if (
    typeof brief.context !== "string" ||
    typeof brief.proposedChange !== "string" ||
    typeof brief.whyItMatters !== "string" ||
    typeof brief.whyHumanNeeded !== "string"
  ) {
    return null;
  }
  const context = normalizeBriefField(brief.context);
  const proposedChange = normalizeBriefField(brief.proposedChange);
  const whyItMatters = normalizeBriefField(brief.whyItMatters);
  const whyHumanNeeded = normalizeBriefField(brief.whyHumanNeeded);
  if (
    context.length < 8 ||
    proposedChange.length < 8 ||
    whyItMatters.length < 8 ||
    whyHumanNeeded.length < 8
  ) {
    return null;
  }
  return {
    context,
    proposedChange,
    whyItMatters,
    whyHumanNeeded,
    escalationKind: brief.escalationKind,
  };
}

/**
 * Resolves the uncut 4-Part Human Review Brief for one staged proposal (`D010`).
 *
 * 1. Uses the Host-generated `item.humanBrief` when `WOS-64` supplied a complete, valid brief.
 * 2. Otherwise synthesizes it deterministically via `buildDeterministicProposalHumanBrief`,
 *    so the Inbox never falls back to the retired `"Adds a new <type> document: <Title>"`
 *    mechanical headline or a mid-sentence `…` clip.
 *
 * Legacy `Captured live via wikiwiz_capture (...)` footers are stripped from every field by the
 * underlying contract helper, so no tool tag ever reaches human-readable review prose.
 */
export function resolveProposalHumanBrief(
  input: ResolveProposalHumanBriefInput,
): ProposalHumanBrief {
  const provided = input.item.humanBrief;
  if (provided !== undefined) {
    const sanitized = sanitizeProposalHumanBrief(provided);
    if (sanitized !== null) {
      return sanitized;
    }
  }

  const { proposal } = input.item;
  // RPC payloads are untrusted data: tolerate omitted optional fields from older Host versions
  // instead of throwing mid-render (`D007` defensive boundary).
  const targetNode = input.item.currentTargetNode ?? null;
  const title = (input.title ?? "").trim();
  const supersedesNodeId =
    typeof proposal.supersedesNodeId === "string" ? proposal.supersedesNodeId.trim() : "";
  // `plainSummary` is the Host's plain 1-2 sentence "what changed"; it leads the producer
  // rationale so the brief describes the actual edit instead of the filing reason.
  const plainSummary = (input.item.plainSummary ?? "").trim();
  const rationaleSource =
    plainSummary.length > 0 ? plainSummary : (proposal.rationale ?? "");

  return buildDeterministicProposalHumanBrief({
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    candidateEpistemicStatus: proposal.candidateEpistemicStatus,
    targetNodeId: proposal.targetNodeId,
    ...(title.length > 0 ? { targetTitle: title } : {}),
    targetNodeExists: targetNode !== null,
    ...(supersedesNodeId.length > 0 ? { supersedesNodeId } : {}),
    producerId: proposal.producerId,
    rationale: rationaleSource,
    proposedMarkdown: proposal.proposedMarkdown ?? "",
    ...(targetNode !== null ? { currentMarkdown: targetNode.rawMarkdown ?? "" } : {}),
    ...(Array.isArray(proposal.scopes) ? { scopes: proposal.scopes } : {}),
    ...(Array.isArray(proposal.provenanceRefs) ? { provenanceRefs: proposal.provenanceRefs } : {}),
  });
}

// ============================================================================
// Sprint 15 `D020` Compact 1-Pill + 2-Part Brief, Grouping & Comparison Mode
// ============================================================================

export interface ResolveProposalBriefV2Input {
  readonly item: InboxProposalItem;
  readonly title?: string | null;
  readonly canonicalMarkdown?: string | null;
  readonly catalogIndex?: NodeTitleIndex;
}

/**
 * Maps `ProposalBriefV2.defaultComparisonMode` (`"proposed" | "before-after"`) cleanly onto
 * `@wikiwiz/ui`'s `ProposalComparisonMode` (`"rendered" | "before-after"`).
 */
export function mapBriefV2ComparisonMode(
  mode: ProposalBriefV2ComparisonMode | ProposalComparisonMode | undefined | null,
): ProposalComparisonMode {
  return mode === "before-after" ? "before-after" : "rendered";
}

function sanitizeProposalBriefV2(
  brief: ProposalBriefV2,
  fallbackGroupKey: string,
): ProposalBriefV2 | null {
  if (!isProposalReasonPill(brief.reasonPill) || typeof brief.summary !== "string") {
    return null;
  }
  const summary = normalizeBriefField(brief.summary);
  if (summary.length === 0) {
    return null;
  }
  const originLabel =
    typeof brief.originLabel === "string" && brief.originLabel.trim().length > 0
      ? normalizeBriefField(brief.originLabel)
      : "Draft";
  const impactLines = Array.isArray(brief.impactLines)
    ? brief.impactLines
        .filter((line): line is string => typeof line === "string")
        .map((line) => normalizeBriefField(line))
        .filter((line) => line.length > 0)
    : [];
  const defaultComparisonMode: ProposalBriefV2ComparisonMode = isProposalBriefV2ComparisonMode(
    brief.defaultComparisonMode,
  )
    ? brief.defaultComparisonMode
    : "proposed";
  const groupKey =
    typeof brief.groupKey === "string" && brief.groupKey.trim().length > 0
      ? brief.groupKey.trim()
      : fallbackGroupKey;

  const trimmedQuote =
    typeof brief.userDirectedQuote === "string" && brief.userDirectedQuote.trim().length > 0
      ? normalizeBriefField(brief.userDirectedQuote)
      : undefined;

  return {
    reasonPill: brief.reasonPill,
    originLabel,
    summary,
    impactLines,
    defaultComparisonMode,
    groupKey,
    ...(trimmedQuote !== undefined ? { userDirectedQuote: trimmedQuote } : {}),
    ...(typeof brief.deletionRatio === "number" && Number.isFinite(brief.deletionRatio)
      ? { deletionRatio: brief.deletionRatio }
      : {}),
    ...(typeof brief.removedParagraphCount === "number" &&
    Number.isFinite(brief.removedParagraphCount)
      ? { removedParagraphCount: brief.removedParagraphCount }
      : {}),
    ...(typeof brief.autoMergedSectionCount === "number" &&
    Number.isFinite(brief.autoMergedSectionCount)
      ? { autoMergedSectionCount: brief.autoMergedSectionCount }
      : {}),
  };
}

/**
 * Resolves the `D020` compact 1-pill + 2-part brief for an `InboxProposalItem`:
 * prefers Host-supplied `item.briefV2` (or `proposal.briefV2`) and falls back deterministically to
 * `buildProposalBriefV2` so older fixtures and hosts never fall back to 4-part boilerplate.
 */
export function resolveProposalBriefV2(input: ResolveProposalBriefV2Input): ProposalBriefV2 {
  const { item } = input;
  const { proposal } = item;
  const fallbackGroupKey = resolveProposalGroupKey(item);
  const provided = item.briefV2 ?? proposal.briefV2;
  if (provided !== undefined) {
    const sanitized = sanitizeProposalBriefV2(provided, fallbackGroupKey);
    if (sanitized !== null) {
      return sanitized;
    }
  }

  const targetNode = item.currentTargetNode ?? null;
  const title = (input.title ?? targetNode?.title ?? "").trim();
  const supersedesNodeId =
    typeof proposal.supersedesNodeId === "string" ? proposal.supersedesNodeId.trim() : "";
  const supersededTitle =
    supersedesNodeId.length > 0 && input.catalogIndex !== undefined
      ? resolveNodeTitle(supersedesNodeId, input.catalogIndex).replace(/`([^`]+)`/gu, "$1")
      : undefined;
  const summary =
    typeof proposal.summary === "string" && proposal.summary.trim().length > 0
      ? proposal.summary
      : typeof item.plainSummary === "string" && item.plainSummary.trim().length > 0
        ? item.plainSummary
        : typeof proposal.plainSummary === "string" && proposal.plainSummary.trim().length > 0
          ? proposal.plainSummary
          : undefined;
  const currentMarkdown = targetNode?.rawMarkdown ?? input.canonicalMarkdown ?? null;
  const userDirectedQuote = item.userDirectedQuote ?? proposal.userDirectedQuote ?? null;
  const transcriptVerified = item.transcriptVerified ?? proposal.transcriptVerified ?? null;
  const approvalCategory = item.approvalCategory ?? proposal.approvalCategory;

  return buildProposalBriefV2({
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    candidateEpistemicStatus: proposal.candidateEpistemicStatus,
    targetNodeId: proposal.targetNodeId,
    ...(title.length > 0 ? { targetTitle: title } : {}),
    targetNodeExists: targetNode !== null || Boolean(currentMarkdown && currentMarkdown.trim().length > 0),
    ...(supersedesNodeId.length > 0 ? { supersedesNodeId } : {}),
    ...(supersededTitle !== undefined ? { supersededTitle } : {}),
    producerId: proposal.producerId,
    ...(summary !== undefined ? { summary } : {}),
    rationale: proposal.rationale ?? "",
    ...(Array.isArray(proposal.implications) ? { implications: proposal.implications } : {}),
    proposedMarkdown: proposal.proposedMarkdown ?? "",
    currentMarkdown,
    ...(Array.isArray(proposal.scopes) ? { scopes: proposal.scopes } : {}),
    ...(Array.isArray(proposal.provenanceRefs) ? { provenanceRefs: proposal.provenanceRefs } : {}),
    createdAt: proposal.createdAt,
    ...(userDirectedQuote != null ? { userDirectedQuote } : {}),
    ...(transcriptVerified != null ? { transcriptVerified } : {}),
    ...(approvalCategory !== undefined ? { approvalCategory } : {}),
  });
}

/**
 * Resolves the default `ProposalComparisonMode` (`"rendered"` | `"before-after"`) for a diff:
 * honors `briefV2.defaultComparisonMode === "before-after"` and automatically defaults `>30%`
 * rewrites, pure deletions, and conflicts to `"before-after"` (`large_rewrite_defaults_before_after`).
 */
export function resolveDefaultComparisonMode(input: {
  readonly beforeMarkdown: string;
  readonly afterMarkdown: string;
  readonly briefV2?: ProposalBriefV2 | null;
  readonly isConflict?: boolean;
}): ProposalComparisonMode {
  if (input.briefV2?.defaultComparisonMode === "before-after" || input.isConflict === true) {
    return "before-after";
  }
  if (input.beforeMarkdown.trim().length > 0) {
    const metrics = computeProposalMarkdownDiffMetrics(input.beforeMarkdown, input.afterMarkdown);
    if (
      metrics.deletionRatio > AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO ||
      metrics.hasPureParagraphDeletion
    ) {
      return "before-after";
    }
  }
  return "rendered";
}

/**
 * Resolves the same-document grouping key (`D020` §2, `inbox_groups_same_doc_drafts: true`).
 */
export function resolveProposalGroupKey(item: InboxProposalItem): string {
  const fromItem = typeof item.groupKey === "string" ? item.groupKey.trim() : "";
  if (fromItem.length > 0) {
    return fromItem;
  }
  const fromProposal =
    typeof item.proposal.groupKey === "string" ? item.proposal.groupKey.trim() : "";
  if (fromProposal.length > 0) {
    return fromProposal;
  }
  const fromBrief =
    typeof item.briefV2?.groupKey === "string" ? item.briefV2.groupKey.trim() : "";
  if (fromBrief.length > 0) {
    return fromBrief;
  }
  return item.proposal.targetNodeId;
}

export interface InboxProposalGroup {
  readonly groupKey: string;
  readonly targetNodeId: string;
  readonly items: readonly InboxProposalItem[];
}

/**
 * Groups overlapping proposals targeting the same document (`groupKey` / `targetNodeId`) while
 * preserving first-seen group order (`D020` §2).
 */
export function groupInboxProposalItems(
  items: readonly InboxProposalItem[],
): readonly InboxProposalGroup[] {
  const byKey = new Map<string, { targetNodeId: string; items: InboxProposalItem[] }>();
  const orderedKeys: string[] = [];

  for (const item of items) {
    const key = resolveProposalGroupKey(item);
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = { targetNodeId: item.proposal.targetNodeId, items: [] };
      byKey.set(key, bucket);
      orderedKeys.push(key);
    }
    bucket.items.push(item);
  }

  return orderedKeys.map((key) => {
    const bucket = byKey.get(key)!;
    return {
      groupKey: key,
      targetNodeId: bucket.targetNodeId,
      items: bucket.items,
    };
  });
}
