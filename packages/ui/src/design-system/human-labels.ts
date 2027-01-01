/**
 * Human-First Vocabulary, Dark-Cockpit Spine Chapters & Paragraph-Anchor Key-Point Extractors
 * (`WOS-21`, updated in `WOS-25` for `D005` & `spec-human-ui-and-reading-ergonomics`).
 *
 * Implements:
 * - Plain-English labels for ontology enums (`ratified-decision`, `killed-approach`, `derives-from`).
 * - `L0` machine-prefix stripping (`extractHumanThesis`) and `NodeTitleIndex` resolution.
 * - Sprint 2 sentence-case chapters (*Foundations*, *Live systems*, *Decisions*, *Guardrails*,
 *   *Future direction*, *Working notes*) and Dark-Cockpit baseline badge suppression
 *   (`describeDarkCockpitSpineStatus`).
 * - Deterministic section-anchor slugging, TOC extraction (`extractTocHeadings`), and
 *   paragraph-anchored key-point extraction (`extractAnchoredKeyPoints`) for `WOS-27`.
 */

import type {
  DeliveryState,
  EpistemicStatus,
  LinkVerb,
  NodeCatalogItem,
  NodeType,
  ScopeSelector,
} from "../contracts.js";
import type { NodeTitleIndex } from "../contracts.js";

export type BadgeTone =
  | "certified"
  | "active"
  | "shipped"
  | "progress"
  | "planned"
  | "caution"
  | "danger"
  | "draft"
  | "muted";

export interface HumanBadgeDescriptor {
  readonly label: string;
  readonly tone: BadgeTone;
  readonly description: string;
}

export const NODE_TYPE_HUMAN_LABELS: Readonly<Record<NodeType, string>> = {
  vision: "Vision",
  principle: "Principle",
  persona: "Persona",
  problem: "Problem",
  evidence: "Evidence",
  "strategic-bet": "Plan",
  metric: "Metric",
  decision: "Decision",
  "non-goal": "Phase non-goal",
  architecture: "Architecture",
  spec: "Specification",
  playbook: "Playbook",
  glossary: "Glossary",
  landmine: "Known pitfall",
  "killed-approach": "Killed approach",
  "env-fact": "Environment fact",
  note: "Working note",
  "work-ref": "Work reference",
};

export function formatNodeTypeLabel(type: NodeType): string {
  return NODE_TYPE_HUMAN_LABELS[type] ?? type;
}

export function describeCertification(status: EpistemicStatus): HumanBadgeDescriptor {
  switch (status) {
    case "ratified-decision":
      return {
        label: "Ratified",
        tone: "certified",
        description: "Human-ratified decision governing downstream specs and agents.",
      };
    case "active-truth":
      return {
        label: "Active truth",
        tone: "active",
        description: "Certified organizational truth actively compiled into agent context.",
      };
    case "hypothesis":
      return {
        label: "Hypothesis",
        tone: "caution",
        description: "Active hypothesis awaiting empirical validation.",
      };
    case "exploratory":
      return {
        label: "Draft",
        tone: "draft",
        description: "Working note; isolated from official guardrails.",
      };
    case "superseded":
      return {
        label: "Superseded",
        tone: "caution",
        description: "Replaced by a newer decision; excluded from active context.",
      };
    case "archived":
      return {
        label: "Archived",
        tone: "muted",
        description: "Historical record retired from active context.",
      };
  }
}

/**
 * Returns a plain-English Delivery badge, or `null` when delivery is unset
 * (never renders noisy `"Delivery: unset"` pills).
 */
export function describeDelivery(delivery?: DeliveryState): HumanBadgeDescriptor | null {
  if (!delivery) {
    return null;
  }
  switch (delivery) {
    case "shipped":
      return {
        label: "Shipped",
        tone: "shipped",
        description: "Live and verified in the codebase.",
      };
    case "in-progress":
      return {
        label: "In progress",
        tone: "progress",
        description: "Currently under active implementation.",
      };
    case "planned":
      return {
        label: "Planned",
        tone: "planned",
        description: "Approved design awaiting implementation.",
      };
    case "retired":
      return {
        label: "Retired",
        tone: "muted",
        description: "Previously shipped capability now retired.",
      };
  }
}

// ============================================================================
// Sprint 2 Sentence-Case Chapters, 4-Column Flow & Dark-Cockpit Rules (D005)
// ============================================================================

export type WikiWizFlowColumnId =
  | "why-we-build"
  | "decisions"
  | "live-systems"
  | "guardrails";

export type WikiWizSpineChapterId =
  | WikiWizFlowColumnId
  | "future-direction"
  | "working-notes";

export interface WikiWizChapterMeta<TId extends string = WikiWizSpineChapterId> {
  readonly id: TId;
  /** Sentence-case human heading (`spec-human-ui-and-reading-ergonomics` §2.1). */
  readonly title: string;
  readonly subtitle: string;
  readonly types: readonly NodeType[];
  /** When `true`, hide the chapter from the spine if it holds zero documents. */
  readonly hideWhenEmpty?: boolean;
}

export const WIKIWIZ_FLOW_COLUMNS: readonly WikiWizChapterMeta<WikiWizFlowColumnId>[] = [
  {
    id: "why-we-build",
    title: "Foundations",
    subtitle: "Mission, principles, user problems, evidence, and bets",
    types: ["vision", "principle", "persona", "problem", "strategic-bet", "evidence", "metric"],
  },
  {
    id: "decisions",
    title: "Decisions",
    subtitle: "Ratified architectural and product rulings",
    types: ["decision"],
  },
  {
    id: "live-systems",
    title: "Live systems",
    subtitle: "Architecture boundaries, specifications, playbooks, and glossary",
    types: ["architecture", "spec", "playbook", "glossary"],
  },
  {
    id: "guardrails",
    title: "Guardrails",
    subtitle: "Operational landmines, killed approaches, non-goals, and environment facts",
    types: ["landmine", "killed-approach", "non-goal", "env-fact"],
  },
];

export const WIKIWIZ_SPINE_CHAPTERS: readonly WikiWizChapterMeta<WikiWizSpineChapterId>[] = [
  {
    id: "why-we-build",
    title: "Foundations",
    subtitle: "Mission, principles, user problems, evidence, metrics, and shipped bets",
    types: ["vision", "principle", "persona", "problem", "evidence", "metric"],
  },
  {
    id: "live-systems",
    title: "Live systems",
    subtitle: "Architecture boundaries, specifications, playbooks, and glossary",
    types: ["architecture", "spec", "playbook", "glossary"],
  },
  {
    id: "decisions",
    title: "Decisions",
    subtitle: "Ratified architectural and product rulings",
    types: ["decision"],
  },
  {
    id: "guardrails",
    title: "Guardrails",
    subtitle: "Operational landmines, killed approaches, non-goals, and environment facts",
    types: ["landmine", "killed-approach", "non-goal", "env-fact"],
  },
  {
    id: "future-direction",
    title: "Future direction",
    subtitle: "Planned and in-progress strategic bets",
    types: ["strategic-bet"],
    hideWhenEmpty: true,
  },
  {
    id: "working-notes",
    title: "Working notes",
    subtitle: "Scratch notes and external work references",
    types: ["note", "work-ref"],
    hideWhenEmpty: true,
  },
];

export function spineChapterForNodeType(type: NodeType): WikiWizSpineChapterId {
  for (const chapter of WIKIWIZ_SPINE_CHAPTERS) {
    if (chapter.types.includes(type)) {
      return chapter.id;
    }
  }
  return "working-notes";
}

export interface SpineChapterNodeInput {
  readonly type: NodeType;
  readonly delivery?: DeliveryState;
  readonly status?: EpistemicStatus;
  readonly relativePath?: string;
}

/**
 * Resolves the reading-priority spine chapter for a catalog item (`WOS-193` Theme 11).
 *
 * - `exploratory` documents stored under `wiki/notes/` stay in `working-notes`.
 * - `strategic-bet` documents with `delivery === "shipped"` graduate into `Foundations`
 *   (`why-we-build`, matching `WIKIWIZ_FLOW_COLUMNS`), while `retired` bets step out of
 *   `Future direction` into `working-notes`. Only active forward-looking bets (`planned`,
 *   `in-progress`, or unset) remain in `Future direction` so the chapter hides automatically
 *   (`hideWhenEmpty: true`) when no active bets remain.
 * - All other node types resolve through `spineChapterForNodeType(node.type)`.
 */
export function spineChapterForNode(node: SpineChapterNodeInput): WikiWizSpineChapterId {
  if (node.status === "exploratory" && typeof node.relativePath === "string") {
    const normalizedRelPath = node.relativePath.replace(/\\/gu, "/");
    if (normalizedRelPath.startsWith("wiki/notes/")) {
      return "working-notes";
    }
  }
  if (node.type === "strategic-bet") {
    if (node.delivery === "shipped") {
      return "why-we-build";
    }
    if (node.delivery === "retired") {
      return "working-notes";
    }
    return "future-direction";
  }
  return spineChapterForNodeType(node.type);
}

export function flowColumnForNodeType(type: NodeType): WikiWizFlowColumnId {
  for (const column of WIKIWIZ_FLOW_COLUMNS) {
    if (column.types.includes(type)) {
      return column.id;
    }
  }
  return "live-systems";
}

/**
 * Dark-Cockpit rule (`D005` §1): settled `active-truth` / `ratified-decision` items whose
 * delivery is either `"shipped"` or unset (and `needsReview` is false) are baseline truth and
 * wear **zero badges** in the chapter spine.
 */
export function isSettledDarkCockpitBaseline(
  item: Pick<NodeCatalogItem, "status" | "delivery" | "needsReview">,
): boolean {
  if (item.needsReview) {
    return false;
  }
  const settledStatus = item.status === "active-truth" || item.status === "ratified-decision";
  if (!settledStatus) {
    return false;
  }
  return item.delivery === undefined || item.delivery === "shipped";
}

/**
 * Returns subtle sentence-case status text for non-baseline spine rows, or `null` when settled
 * under the Dark-Cockpit rule (`D005`).
 */
export function describeDarkCockpitSpineStatus(
  item: Pick<NodeCatalogItem, "status" | "delivery" | "needsReview">,
): string | null {
  if (isSettledDarkCockpitBaseline(item)) {
    return null;
  }
  if (item.needsReview) {
    return "Needs review";
  }
  if (item.delivery && item.delivery !== "shipped") {
    switch (item.delivery) {
      case "in-progress":
        return "In progress";
      case "planned":
        return "Planned";
      case "retired":
        return "Retired";
    }
  }
  switch (item.status) {
    case "exploratory":
      return "Draft";
    case "hypothesis":
      return "Hypothesis";
    case "superseded":
      return "Superseded";
    case "archived":
      return "Archived";
    default:
      return null;
  }
}

// ============================================================================
// Backwards-Compatible Sprint 1 Causal Groups (preserved until WOS-27 / WOS-31)
// ============================================================================

export type HumanCausalGroupId =
  | "strategy"
  | "decisions"
  | "architecture"
  | "guardrails"
  | "notes";

export interface HumanCausalGroupMeta {
  readonly id: HumanCausalGroupId;
  readonly title: string;
  readonly subtitle: string;
  readonly types: readonly NodeType[];
}

export const HUMAN_CAUSAL_GROUPS: readonly HumanCausalGroupMeta[] = [
  {
    id: "strategy",
    title: "Vision & Strategy",
    subtitle: "Foundations: mission, core principles, personas, and bets",
    types: ["vision", "principle", "persona", "problem", "evidence", "strategic-bet", "metric"],
  },
  {
    id: "decisions",
    title: "Decisions",
    subtitle: "Ratified architectural and product rulings (D001+)",
    types: ["decision"],
  },
  {
    id: "architecture",
    title: "Architecture & Specs",
    subtitle: "System boundaries, contracts, schemas, and terminology",
    types: ["architecture", "spec", "glossary"],
  },
  {
    id: "guardrails",
    title: "Playbooks & Guardrails",
    subtitle: "Operating procedures, SDK landmines, killed approaches, and V1 non-goals",
    types: ["playbook", "landmine", "killed-approach", "non-goal", "env-fact"],
  },
  {
    id: "notes",
    title: "Working Notes",
    subtitle: "Working drafts and external execution references",
    types: ["note", "work-ref"],
  },
];

export function causalGroupForNodeType(type: NodeType): HumanCausalGroupId {
  for (const group of HUMAN_CAUSAL_GROUPS) {
    if (group.types.includes(type)) {
      return group.id;
    }
  }
  return "notes";
}

// ============================================================================
// Human Title & L0 Thesis Formatting
// ============================================================================

export interface SplitHeadline {
  /** Optional prefix tag such as `"D001"` on decisions, or `null` when stripped cleanly. */
  readonly codeTag: string | null;
  /** Clean human headline without redundant `"Spec: "` / `"Architecture: "` prefixes. */
  readonly headline: string;
}

const REDUNDANT_TITLE_PREFIX =
  /^(?:Spec|Specification|Architecture|Playbook|Landmine|Killed\s+Approach|Environment\s+Fact|Working\s+Note|Exploratory\s+Note|Note|Non-Goal|Strategic\s+Bet|Glossary|Principle|Vision)\s*:\s*/iu;

const DECISION_CODE_PREFIX = /^(D[0-9]{3,4})\s*:\s*(.+)$/u;

export function cleanDisplayTitle(rawTitle: string): SplitHeadline {
  const normalized = rawTitle
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/^\/\/+\s*/u, "")
    .trim();

  const decisionMatch = DECISION_CODE_PREFIX.exec(normalized);
  if (decisionMatch && decisionMatch[1] && decisionMatch[2]) {
    return {
      codeTag: decisionMatch[1],
      headline: decisionMatch[2].replace(/^\/\/+\s*/u, "").trim(),
    };
  }

  const stripped = normalized
    .replace(REDUNDANT_TITLE_PREFIX, "")
    .replace(/^\/\/+\s*/u, "")
    .trim();
  return {
    codeTag: null,
    headline: stripped.length > 0 ? stripped : normalized,
  };
}

/**
 * Fallback humanizer used only when an ID is absent from `NodeTitleIndex`.
 */
export function humanizeNodeSlug(nodeId: string): string {
  const trimmed = nodeId.trim();
  const decisionSlug = /^(D[0-9]{3,4})-(.+)$/u.exec(trimmed);
  if (decisionSlug && decisionSlug[1] && decisionSlug[2]) {
    const words = decisionSlug[2].replace(/-/gu, " ");
    return `${decisionSlug[1]}: ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  }
  const stripped = trimmed
    .replace(/^(?:spec|arch|landmine|playbook|ng|vision|principles|glossary)-/u, "")
    .replace(/-/gu, " ");
  return stripped.length > 0
    ? `${stripped.charAt(0).toUpperCase()}${stripped.slice(1)}`
    : trimmed;
}

export function buildNodeTitleIndex(
  items: readonly NodeCatalogItem[] | undefined,
): NodeTitleIndex {
  const map = new Map<string, NodeCatalogItem>();
  if (!items) {
    return map;
  }
  for (const item of items) {
    map.set(item.id, item);
  }
  return map;
}

export function resolveNodeTitle(
  nodeId: string,
  catalogIndex?: NodeTitleIndex,
): string {
  const found = catalogIndex?.get(nodeId);
  if (found) {
    const { codeTag, headline } = cleanDisplayTitle(found.title);
    const joined = codeTag ? `${codeTag}: ${headline}` : headline;
    return joined.replace(/`([^`]+)`/gu, "$1").trim();
  }
  return humanizeNodeSlug(nodeId);
}

// ============================================================================
// Sprint 3 Concise `nav_title` & Topic Folder Grouping Helpers (`WOS-33`)
// ============================================================================

export interface SpineNavTitleInput {
  readonly id: string;
  readonly title: string;
  readonly navTitle?: string;
  readonly type?: NodeType;
}

const KNOWN_TOPIC_ACRONYMS: Readonly<Record<string, string>> = {
  ai: "AI",
  api: "API",
  ast: "AST",
  cli: "CLI",
  crdt: "CRDT",
  css: "CSS",
  ddl: "DDL",
  dom: "DOM",
  dsh: "DSH",
  fts: "FTS",
  fts5: "FTS5",
  gfm: "GFM",
  gtm: "GTM",
  gui: "GUI",
  hmr: "HMR",
  http: "HTTP",
  ipc: "IPC",
  json: "JSON",
  jsonl: "JSONL",
  llm: "LLM",
  mcp: "MCP",
  pr: "PR",
  rpc: "RPC",
  sdk: "SDK",
  sql: "SQL",
  sqlite: "SQLite",
  toc: "TOC",
  ui: "UI",
  uri: "URI",
  ux: "UX",
  wizos: "WizOS",
  wysiwyg: "WYSIWYG",
  yaml: "YAML",
};

const SUBFOLDER_TOPIC_FALLBACKS: Readonly<Record<string, string>> = {
  vision: "Strategy & mission",
  principles: "Strategy & mission",
  decisions: "Architecture rulings",
  architecture: "System boundaries",
  specs: "Specifications",
  playbooks: "Playbooks",
  glossary: "Terminology",
  landmines: "Runtime guardrails",
  "killed-approaches": "Killed approaches",
  "env-facts": "Environment facts",
  "non-goals": "Phase boundaries",
  "strategic-bets": "Future direction",
  notes: "Working notes",
};

function clipWordsWithoutMidWordCut(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/gu, " ").trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  const slice = cleaned.slice(0, maxChars + 1);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= 12) {
    return slice
      .slice(0, lastSpace)
      .replace(/[,:;·\-/(&+\s]+$/u, "")
      .trim();
  }
  return cleaned.slice(0, maxChars).trim();
}

/**
 * Resolves a concise, mid-word-safe navigation label (`<= 42` chars; target `<= 34` chars)
 * for sidebar rows, inline `[[wikilinks]]`, `Start here`, and `System flow` cards (`WOS-33`).
 */
export function resolveSpineNavTitle(item: SpineNavTitleInput): string {
  if (item.navTitle && item.navTitle.trim().length > 0) {
    return item.navTitle
      .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
      .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
      .replace(/`([^`]+)`/gu, "$1")
      .replace(/\s*\u2014\s*/gu, " · ")
      .replace(/\s+/gu, " ")
      .trim();
  }

  const normalizedRaw = item.title
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\s*\u2014\s*/gu, " · ")
    .trim();

  const { codeTag, headline } = cleanDisplayTitle(normalizedRaw);
  let conciseHeadline = headline;

  // Strip trailing parenthetical qualifiers (`Foo Bar (Detailed Subtitle)`) when over 34 chars
  if ((codeTag ? `${codeTag} · ${conciseHeadline}`.length : conciseHeadline.length) > 34) {
    const withoutParen = conciseHeadline.replace(/\s*\([^)]*\)\s*$/u, "").trim();
    if (withoutParen.length >= 6) {
      conciseHeadline = withoutParen;
    }
  }

  const joined = codeTag ? `${codeTag} · ${conciseHeadline}` : conciseHeadline;
  if (joined.length > 0) {
    return clipWordsWithoutMidWordCut(joined, 38);
  }
  return clipWordsWithoutMidWordCut(humanizeNodeSlug(item.id), 38);
}

export function resolveNodeNavTitle(
  nodeId: string,
  catalogIndex?: NodeTitleIndex,
): string {
  const found = catalogIndex?.get(nodeId);
  if (found) {
    return resolveSpineNavTitle(found);
  }
  return clipWordsWithoutMidWordCut(humanizeNodeSlug(nodeId), 38);
}

function humanizeSlugWords(slug: string): string {
  const words = slug
    .trim()
    .split(/[-_/.\s]+/u)
    .filter((w) => w.length > 0);
  if (words.length === 0) {
    return "General";
  }
  return words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      const acronym = KNOWN_TOPIC_ACRONYMS[lower];
      if (acronym) {
        return acronym;
      }
      if (idx === 0) {
        return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
      }
      return lower;
    })
    .join(" ");
}

export function slugifyTopicId(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `topic:${slug || "general"}`;
}

export interface TopicGroupableItem extends SpineNavTitleInput {
  readonly topic?: string;
  readonly scopes?: readonly ScopeSelector[];
  readonly relativePath?: string;
}

/**
 * Derives a clean sentence-case topic folder label for an item:
 * 1. Explicit frontmatter `item.topic` when set.
 * 2. Nested subfolder under `wiki/<layer>/<topic>/...` when present (scales cleanly to 200+ docs).
 * 3. First `domain:<slug>` scope humanized into plain English.
 * 4. Standard `wiki/<layer>/` folder label or `"General"` fallback.
 */
export function deriveTopicLabel(item: TopicGroupableItem): string {
  if (item.topic && item.topic.trim().length > 0) {
    return item.topic.replace(/\s*\u2014\s*/gu, " · ").replace(/\s+/gu, " ").trim();
  }

  if (item.relativePath) {
    const segments = item.relativePath
      .replace(/\\/gu, "/")
      .replace(/^\/+/u, "")
      .split("/")
      .filter(Boolean);
    // e.g. wiki/specs/billing/spec-foo.md -> "Billing"
    if (segments[0] === "wiki" && segments.length >= 4 && segments[2]) {
      return humanizeSlugWords(segments[2]);
    }
  }

  if (item.scopes && item.scopes.length > 0) {
    for (const selector of item.scopes) {
      if (selector.startsWith("domain:")) {
        const domainSlug = selector.slice("domain:".length).trim();
        if (domainSlug.length > 0) {
          return humanizeSlugWords(domainSlug);
        }
      }
    }
  }

  if (item.relativePath) {
    const segments = item.relativePath
      .replace(/\\/gu, "/")
      .replace(/^\/+/u, "")
      .split("/")
      .filter(Boolean);
    const layerDir = segments[0] === "wiki" ? segments[1] : segments[0];
    if (layerDir) {
      return SUBFOLDER_TOPIC_FALLBACKS[layerDir] ?? humanizeSlugWords(layerDir);
    }
  }

  return "General";
}

export interface ChapterTopicGroup<T extends TopicGroupableItem = NodeCatalogItem> {
  /** Deterministic stable folder key for `collapsedTopicIds` persistence (`"topic:<slug>"`). */
  readonly topicId: string;
  /** Sentence-case human folder heading (e.g. `"Core engine"`, `"DSH plugin & UI"`). */
  readonly label: string;
  /** Deterministically sorted items inside this topic folder. */
  readonly items: readonly T[];
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function extractDecisionSortNum(idOrTitle: string): number | null {
  const m = /^D(\d{3,4})\b/u.exec(idOrTitle.trim());
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

function compareTopicItems<T extends TopicGroupableItem>(left: T, right: T): number {
  const leftDec = extractDecisionSortNum(left.id) ?? extractDecisionSortNum(left.title);
  const rightDec = extractDecisionSortNum(right.id) ?? extractDecisionSortNum(right.title);
  if (leftDec !== null && rightDec !== null && leftDec !== rightDec) {
    return leftDec - rightDec;
  }
  const leftLabel = resolveSpineNavTitle(left).toLowerCase();
  const rightLabel = resolveSpineNavTitle(right).toLowerCase();
  return compareCodeUnits(leftLabel, rightLabel) || compareCodeUnits(left.id, right.id);
}

export interface GroupChapterItemsByTopicOptions {
  /**
   * When `true`, folds isolated 1-document topics so multi-topic chapters never fragment into
   * noisy 1-item topic folders (`WOS-193` Theme 11). Defaults to `false` to preserve raw topic
   * bucket diagnostics for existing callers.
   */
  readonly foldSingletons?: boolean;
}

export interface ChapterTopicPartition<T extends TopicGroupableItem = NodeCatalogItem> {
  /** Collapsible multi-document (or explicit small-chapter) topic folders, deterministically sorted. */
  readonly folders: readonly ChapterTopicGroup<T>[];
  /**
   * Singleton items folded out of 1-document topics so they render directly as top-level chapter
   * rows without creating noisy 1-item folders (`WOS-193` Theme 11).
   */
  readonly unfolderedItems: readonly T[];
}

interface RawTopicBucket<T extends TopicGroupableItem> {
  readonly topicId: string;
  readonly label: string;
  readonly items: T[];
  hasExplicitTopic: boolean;
}

function sortTopicGroups<T extends TopicGroupableItem>(
  groups: ChapterTopicGroup<T>[],
): readonly ChapterTopicGroup<T>[] {
  groups.sort((left, right) => {
    const leftGeneral = left.topicId === "topic:general" ? 1 : 0;
    const rightGeneral = right.topicId === "topic:general" ? 1 : 0;
    if (leftGeneral !== rightGeneral) {
      return leftGeneral - rightGeneral;
    }
    return (
      compareCodeUnits(left.label.toLowerCase(), right.label.toLowerCase()) ||
      compareCodeUnits(left.topicId, right.topicId)
    );
  });
  return groups;
}

function collectRawTopicBuckets<T extends TopicGroupableItem>(
  items: readonly T[],
): RawTopicBucket<T>[] {
  const buckets = new Map<string, RawTopicBucket<T>>();
  for (const item of items) {
    const hasExplicitTopic = typeof item.topic === "string" && item.topic.trim().length > 0;
    const label = deriveTopicLabel(item);
    const topicId = slugifyTopicId(label);
    const existing = buckets.get(topicId);
    if (existing) {
      existing.items.push(item);
      if (hasExplicitTopic) {
        existing.hasExplicitTopic = true;
      }
    } else {
      buckets.set(topicId, {
        topicId,
        label,
        items: [item],
        hasExplicitTopic,
      });
    }
  }
  return [...buckets.values()];
}

function toSortedTopicGroup<T extends TopicGroupableItem>(
  bucket: RawTopicBucket<T>,
): ChapterTopicGroup<T> {
  return {
    topicId: bucket.topicId,
    label: bucket.label,
    items: [...bucket.items].sort(compareTopicItems),
  };
}

/**
 * Partitions a chapter's items into collapsible topic folders plus unfoldered top-level rows,
 * preventing isolated 1-document topics from fragmenting multi-topic chapters (`WOS-193` Theme 11).
 *
 * Deterministic rule:
 * - Single-topic chapters (`<= 1` topic bucket) return that bucket in `folders` with zero
 *   `unfolderedItems`, so `flatten_single_topic_chapters` flattens them directly.
 * - Multi-topic chapters with `>= 1` multi-document topic (`>= 2` items) keep every multi-document
 *   topic as a folder and fold every 1-document topic into sorted `unfolderedItems`.
 * - Chapters with zero multi-document topics preserve explicit author-declared `topic:` folders
 *   only when `>= 2` explicit topics exist (folding any auto-derived singletons into
 *   `unfolderedItems`); otherwise all items become `unfolderedItems` so the chapter flattens cleanly.
 */
export function partitionChapterItemsByTopic<T extends TopicGroupableItem>(
  items: readonly T[],
): ChapterTopicPartition<T> {
  if (items.length === 0) {
    return { folders: [], unfolderedItems: [] };
  }

  const rawBuckets = collectRawTopicBuckets(items);
  if (rawBuckets.length <= 1) {
    return {
      folders: rawBuckets.map(toSortedTopicGroup),
      unfolderedItems: [],
    };
  }

  const multiDocBuckets = rawBuckets.filter((bucket) => bucket.items.length >= 2);
  if (multiDocBuckets.length > 0) {
    const foldedItems = rawBuckets
      .filter((bucket) => bucket.items.length < 2)
      .flatMap((bucket) => bucket.items)
      .sort(compareTopicItems);
    return {
      folders: sortTopicGroups(multiDocBuckets.map(toSortedTopicGroup)),
      unfolderedItems: foldedItems,
    };
  }

  const explicitBuckets = rawBuckets.filter((bucket) => bucket.hasExplicitTopic);
  if (explicitBuckets.length >= 2) {
    const autoDerivedSingletons = rawBuckets
      .filter((bucket) => !bucket.hasExplicitTopic)
      .flatMap((bucket) => bucket.items)
      .sort(compareTopicItems);
    return {
      folders: sortTopicGroups(explicitBuckets.map(toSortedTopicGroup)),
      unfolderedItems: autoDerivedSingletons,
    };
  }

  return {
    folders: [],
    unfolderedItems: [...items].sort(compareTopicItems),
  };
}

/**
 * Groups chapter items into deterministic, collapsible nested topic folders (`WOS-33` / `WOS-37`).
 * Pass `{ foldSingletons: true }` to fold isolated 1-document topics into `"General"` (or flatten
 * all-singleton chapters into one `"General"` bucket) per `WOS-193` Theme 11.
 */
export function groupChapterItemsByTopic<T extends TopicGroupableItem>(
  items: readonly T[],
  options: GroupChapterItemsByTopicOptions = {},
): readonly ChapterTopicGroup<T>[] {
  if (items.length === 0) {
    return [];
  }

  if (options.foldSingletons === true) {
    const partition = partitionChapterItemsByTopic(items);
    if (partition.unfolderedItems.length === 0) {
      return partition.folders;
    }
    if (partition.folders.length === 0) {
      return [
        {
          topicId: "topic:general",
          label: "General",
          items: partition.unfolderedItems,
        },
      ];
    }
    const existingGeneral = partition.folders.find(
      (folder) => folder.topicId === "topic:general",
    );
    const otherFolders = partition.folders.filter(
      (folder) => folder.topicId !== "topic:general",
    );
    const mergedGeneralItems = existingGeneral
      ? [...existingGeneral.items, ...partition.unfolderedItems].sort(compareTopicItems)
      : partition.unfolderedItems;
    return sortTopicGroups([
      ...otherFolders,
      {
        topicId: "topic:general",
        label: "General",
        items: mergedGeneralItems,
      },
    ]);
  }

  const rawBuckets = collectRawTopicBuckets(items);
  return sortTopicGroups(rawBuckets.map(toSortedTopicGroup));
}

/**
 * Strips machine framing (`[id | type | status | delivery] — ... — scopes: ...`) from an `L0`
 * signature so humans see a clean 1-sentence prose summary.
 */
export function extractHumanThesis(
  l0Signature: string | undefined | null,
  fallbackTitle?: string,
): string {
  if (!l0Signature || l0Signature.trim().length === 0) {
    return "";
  }
  let text = l0Signature
    .trim()
    .replace(/^\[[^\]]+\]\s*(?:—|--|-|:)\s*/u, "")
    .replace(/\s*(?:—|--|-)?\s*\(?scopes:\s*[^)]+\)?\.?\s*$/iu, "")
    .replace(/\s*\[scopes:[^\]]+\]\s*$/iu, "")
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\[\[([^\]]+)\]\]/gu, (_m, id: string) => humanizeNodeSlug(id))
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .trim();

  if (fallbackTitle) {
    const { headline } = cleanDisplayTitle(fallbackTitle);
    if (
      text.toLowerCase() === fallbackTitle.trim().toLowerCase() ||
      text.toLowerCase() === headline.toLowerCase()
    ) {
      return "";
    }
    if (text.startsWith(`${fallbackTitle}:`) || text.startsWith(`${fallbackTitle} —`)) {
      text = text.slice(fallbackTitle.length + 1).replace(/^[—:\s]+/u, "").trim();
    }
  }
  return text.replace(/\s*\u2014\s*/gu, " · ").trim();
}

// ============================================================================
// Paragraph-Anchored Key-Point & Read-Along TOC Helpers (WOS-25 / WOS-27)
// ============================================================================

export interface DocumentTocHeading {
  /** Deterministic DOM anchor matching `RichMarkdownArticle`'s `id` / `data-section-anchor`. */
  readonly anchorId: string;
  readonly level: 2 | 3 | 4;
  /** Clean plain-text heading label (inline Markdown & leading section numbers preserved cleanly). */
  readonly title: string;
  /** 0-based index inside `parseRichMarkdownBlocks(markdown, { stripLeadingH1 })`. */
  readonly blockIndex: number;
}

export interface ParagraphAnchoredKeyPoint {
  /** 1-based takeaway number (`1`, `2`, ...). */
  readonly number: number;
  /** Concise plain-English takeaway sentence with zero raw Markdown or YAML syntax. */
  readonly text: string;
  /** Deterministic anchor ID of the backing `##` / `###` heading or paragraph block (`sec-...` / `blk-...`). */
  readonly anchorId: string;
  /** Human section heading backing this takeaway (e.g. `"Decision"` or `"Overview"`). */
  readonly sectionTitle: string;
  /** 0-based block index inside `RichMarkdownArticle` for scroll & 1.5s highlight pulse. */
  readonly blockIndex: number;
  /** 0-based paragraph/list block index of the specific supporting passage. */
  readonly paragraphIndex: number;
}

export interface ExtractAnchoredKeyPointsOptions {
  readonly bodyMarkdown: string;
  readonly l1Digest?: string | null;
  readonly title?: string;
  readonly maxPoints?: number;
  readonly catalogIndex?: NodeTitleIndex;
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u;
const MD_FENCE_OPEN_RE = /^(`{3,}|~{3,})(.*)$/u;
const MD_HEADING_RE = /^(#{1,6})\s+(.*)$/u;
const MD_DIVIDER_RE = /^(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[\*\s]*|_\s*_\s*_[_\s]*)$/u;
const MD_UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/u;
const MD_ORDERED_ITEM_RE = /^\s*\d+[.)]\s+(.*)$/u;
const MD_QUOTE_LINE_RE = /^>\s?(.*)$/u;
const MD_TABLE_SEP_CELL_RE = /^:?-{2,}:?$/u;

/**
 * Strips inline Markdown tokens (`**bold**`, `*italic*`, `` `code` ``, `[label](url)`,
 * `[[node-id]]` wikilinks, LaTeX arrows) into clean human prose with zero em dashes.
 */
export function stripMarkdownInlineFormatting(
  raw: string,
  catalogIndex?: NodeTitleIndex,
): string {
  const codeTokens: string[] = [];
  const withResolvedLinks = raw
    .replace(/\$\\rightarrow\$|\\rightarrow/gu, "→")
    .replace(/\$\\leftarrow\$|\\leftarrow/gu, "←")
    .replace(/\$\\leftrightarrow\$|\\leftrightarrow/gu, "↔")
    .replace(/\$\\times\$|\\times/gu, "×")
    .replace(/`\[\[([^\]]+)\]\]`/gu, (_m, id: string) => resolveNodeTitle(id.trim(), catalogIndex))
    .replace(/\[\[([^\]]+)\]\]/gu, (_m, id: string) => resolveNodeTitle(id.trim(), catalogIndex));

  // Protect inline code spans before stripping bold/italic markers so glob asterisks
  // inside backticks (e.g. **Rejected `docs/*.md` 1-for-1**) never break bold matching.
  const masked = withResolvedLinks.replace(
    /``([\s\S]*?)``|`([^`]+)`/gu,
    (_m, dbl: string | undefined, sgl: string | undefined) => {
      const token = `\uE000${codeTokens.length}\uE001`;
      codeTokens.push(dbl ?? sgl ?? "");
      return token;
    },
  );

  const stripped = masked
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/\*\*\*([\s\S]*?)\*\*\*/gu, "$1")
    .replace(/___([\s\S]*?)___/gu, "$1")
    .replace(/\*\*([\s\S]*?)\*\*/gu, "$1")
    .replace(/(^|[\s(\["'“‘*])__([\s\S]*?)__(?=$|[\s.,;:!?)\]"'”’*])/gu, "$1$2")
    .replace(/\*([^\s*](?:[^*]*?[^\s*])?)\*/gu, "$1")
    .replace(/(^|[\s(\["'“‘])_(\S(?:[^_]*?\S)?)_(?=$|[\s.,;:!?)\]"'”’])/gu, "$1$2");

  const restored = stripped.replace(/\uE000(\d+)\uE001/gu, (_m, idxStr: string) => {
    return codeTokens[Number.parseInt(idxStr, 10)] ?? "";
  });

  return restored
    .replace(/\s*—\s*/gu, " · ")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Produces a deterministic DOM-safe section anchor ID (`sec-<ordinal>-<slug>`) used by both
 * `RichMarkdownArticle` (`markdown.tsx`) and `extractTocHeadings` / `extractAnchoredKeyPoints`.
 */
export function slugifySectionAnchor(headingText: string, ordinal = 0): string {
  const plain = stripMarkdownInlineFormatting(headingText)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return plain.length > 0 ? `sec-${ordinal}-${plain}` : `sec-${ordinal}`;
}

/**
 * Produces the deterministic anchor ID for a non-heading block at `blockIndex` (`blk-<blockIndex>`).
 */
export function blockAnchorId(blockIndex: number): string {
  return `blk-${blockIndex}`;
}

interface ScannedDocBlock {
  readonly blockIndex: number;
  readonly anchorId: string;
  readonly kind: "heading" | "paragraph" | "list" | "quote" | "code" | "table" | "divider";
  readonly headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  readonly text: string;
  readonly listItems?: readonly string[];
}

function isTableSeparatorLine(line: string, expectedCols: number): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((c) => c.trim());
  if (cells.length !== expectedCols || cells.length === 0) return false;
  return cells.every((c) => MD_TABLE_SEP_CELL_RE.test(c));
}

function scanDocumentBlocks(
  rawSource: string,
  stripLeadingH1 = true,
): readonly ScannedDocBlock[] {
  const source = rawSource.replace(FRONTMATTER_BLOCK_RE, "");
  const lines = source.split(/\r?\n/u);
  const blocks: ScannedDocBlock[] = [];
  let paragraphLines: string[] = [];
  let headingOrdinal = 0;

  const flushParagraph = (): void => {
    if (paragraphLines.length > 0) {
      const blockIndex = blocks.length;
      blocks.push({
        blockIndex,
        anchorId: blockAnchorId(blockIndex),
        kind: "paragraph",
        text: paragraphLines.join(" ").trim(),
      });
      paragraphLines = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      flushParagraph();
      i += 1;
      continue;
    }

    const fenceOpen = MD_FENCE_OPEN_RE.exec(trimmed);
    if (fenceOpen?.[1]) {
      flushParagraph();
      const marker = fenceOpen[1];
      const ch = marker[0] ?? "`";
      i += 1;
      while (i < lines.length) {
        const candidate = (lines[i] ?? "").trim();
        if (
          candidate.length >= marker.length &&
          candidate.startsWith(ch.repeat(marker.length)) &&
          [...candidate].every((c) => c === ch)
        ) {
          i += 1;
          break;
        }
        i += 1;
      }
      const blockIndex = blocks.length;
      blocks.push({
        blockIndex,
        anchorId: blockAnchorId(blockIndex),
        kind: "code",
        text: "",
      });
      continue;
    }

    if (MD_DIVIDER_RE.test(trimmed)) {
      flushParagraph();
      const blockIndex = blocks.length;
      blocks.push({
        blockIndex,
        anchorId: blockAnchorId(blockIndex),
        kind: "divider",
        text: "",
      });
      i += 1;
      continue;
    }

    const headingMatch = MD_HEADING_RE.exec(trimmed);
    if (headingMatch?.[1]) {
      flushParagraph();
      const level = Math.min(Math.max(headingMatch[1].length, 1), 6) as 1 | 2 | 3 | 4 | 5 | 6;
      const text = (headingMatch[2] ?? "").trim();
      if (stripLeadingH1 && blocks.length === 0 && level === 1) {
        i += 1;
        continue;
      }
      const blockIndex = blocks.length;
      const anchorId = slugifySectionAnchor(text, headingOrdinal);
      headingOrdinal += 1;
      blocks.push({
        blockIndex,
        anchorId,
        kind: "heading",
        headingLevel: level,
        text,
      });
      i += 1;
      continue;
    }

    if (i + 1 < lines.length && trimmed.includes("|")) {
      const headerCells = trimmed
        .replace(/^\|/u, "")
        .replace(/\|$/u, "")
        .split("|");
      if (headerCells.length > 0 && isTableSeparatorLine(lines[i + 1] ?? "", headerCells.length)) {
        flushParagraph();
        i += 2;
        while (i < lines.length) {
          const rowTrim = (lines[i] ?? "").trim();
          if (rowTrim.length === 0 || !rowTrim.includes("|")) break;
          i += 1;
        }
        const blockIndex = blocks.length;
        blocks.push({
          blockIndex,
          anchorId: blockAnchorId(blockIndex),
          kind: "table",
          text: "",
        });
        continue;
      }
    }

    if (MD_QUOTE_LINE_RE.test(trimmed)) {
      flushParagraph();
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const m = MD_QUOTE_LINE_RE.exec((lines[i] ?? "").trim());
        if (!m) break;
        quoteLines.push((m[1] ?? "").trim());
        i += 1;
      }
      const blockIndex = blocks.length;
      blocks.push({
        blockIndex,
        anchorId: blockAnchorId(blockIndex),
        kind: "quote",
        text: quoteLines.join(" ").trim(),
      });
      continue;
    }

    const ulMatch = MD_UNORDERED_ITEM_RE.exec(rawLine);
    const olMatch = MD_ORDERED_ITEM_RE.exec(rawLine);
    if (ulMatch || olMatch) {
      flushParagraph();
      const ordered = olMatch !== null;
      const items: string[] = [];
      while (i < lines.length) {
        const lRaw = lines[i] ?? "";
        const lTrim = lRaw.trim();
        if (lTrim.length === 0) break;
        const m = ordered ? MD_ORDERED_ITEM_RE.exec(lRaw) : MD_UNORDERED_ITEM_RE.exec(lRaw);
        if (m) {
          items.push((m[1] ?? "").trim());
          i += 1;
          continue;
        }
        if (/^\s{2,}\S/u.test(lRaw) && items.length > 0) {
          const sub = lTrim.replace(/^[-*+]\s+/u, "");
          items[items.length - 1] = `${items[items.length - 1]} ${sub}`;
          i += 1;
          continue;
        }
        break;
      }
      const blockIndex = blocks.length;
      blocks.push({
        blockIndex,
        anchorId: blockAnchorId(blockIndex),
        kind: "list",
        text: items[0] ?? "",
        listItems: items,
      });
      continue;
    }

    paragraphLines.push(trimmed);
    i += 1;
  }

  flushParagraph();
  return blocks;
}

export const KEY_POINT_MAX_CHARS = 220;

const SENTENCE_ABBREV_RE = /(?:^|[\s(])(?:e\.g|i\.e|vs|etc|cf|fig|no|mr|mrs|dr|st|v\d+)\.$/iu;
const TRAILING_DANGLING_WORD_RE =
  /\s+(?:and|or|but|while|whereas|with|without|for|to|of|in|on|at|by|from|into|through|across|the|a|an|that|which|who|whose|whether|when|where|such\s+as|including)$/iu;

function ensureSentenceEnding(text: string): string {
  const cleaned = text
    .replace(/(?:\.\.\.|…)+$/gu, "")
    .replace(/[,:;·\-/(&+،、，；：\s]+$/u, "")
    .trim();
  if (cleaned.length === 0) {
    return "";
  }
  return /[.!?。！？।॥؟]$/u.test(cleaned) ? cleaned : `${cleaned}.`;
}

function splitCompleteSentences(plain: string): readonly string[] {
  const sentences: string[] = [];
  let start = 0;
  let parenDepth = 0;

  for (let idx = 0; idx < plain.length; idx += 1) {
    const ch = plain[idx];
    if (ch === "(" || ch === "（") {
      parenDepth += 1;
      continue;
    }
    if ((ch === ")" || ch === "）") && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    const isCjkTerminator = ch === "。" || ch === "！" || ch === "？";
    const isSpacedTerminator =
      ch === "." || ch === "!" || ch === "?" || ch === "।" || ch === "॥" || ch === "؟";
    if (parenDepth === 0 && (isCjkTerminator || isSpacedTerminator)) {
      const nextChar = plain[idx + 1];
      const isBoundaryAfter =
        isCjkTerminator || nextChar === undefined || /\s/u.test(nextChar);
      if (!isBoundaryAfter) {
        continue;
      }
      const candidate = plain.slice(start, idx + 1).trim();
      if (ch === "." && SENTENCE_ABBREV_RE.test(candidate)) {
        continue;
      }
      if (candidate.length > 0) {
        sentences.push(candidate);
      }
      start = idx + 1;
      while (start < plain.length && /\s/u.test(plain[start] ?? "")) {
        start += 1;
      }
      idx = start - 1;
    }
  }

  if (start < plain.length) {
    const tail = plain.slice(start).trim();
    if (tail.length > 0) {
      sentences.push(tail);
    }
  }

  return sentences;
}

/**
 * Snaps any Markdown paragraph, bullet, or `L1` summary excerpt to complete sentence endings
 * (`<= 220` chars by default) with zero mid-word or mid-clause `...` / `…` truncations (`WOS-39`).
 */
export function snapExcerptToCompleteSentences(
  rawText: string,
  maxChars = KEY_POINT_MAX_CHARS,
  catalogIndex?: NodeTitleIndex,
): string {
  const withNavLinks = rawText
    .replace(/`\[\[([^\]]+)\]\]`/gu, (_m, id: string) => resolveNodeNavTitle(id.trim(), catalogIndex))
    .replace(/\[\[([^\]]+)\]\]/gu, (_m, id: string) => resolveNodeNavTitle(id.trim(), catalogIndex));

  const plain = stripMarkdownInlineFormatting(withNavLinks, catalogIndex)
    .replace(/^(?:\d+[.)]|[-*+•])\s+/u, "")
    .replace(/(?:\.\.\.|…)+$/gu, "")
    .trim();

  if (plain.length === 0) {
    return "";
  }

  const budget = Math.max(48, Math.trunc(maxChars));
  const sentences = splitCompleteSentences(plain);
  const first = sentences[0] ?? plain;

  if (first.length <= budget) {
    const second = sentences[1];
    if (first.length < 56 && second) {
      const firstEnd = ensureSentenceEnding(first);
      const secondEnd = ensureSentenceEnding(second);
      const joiner = /[。！？]$/u.test(firstEnd) ? "" : " ";
      const combined = `${firstEnd}${joiner}${secondEnd}`;
      if (combined.length <= budget) {
        return combined;
      }
    }
    return ensureSentenceEnding(first);
  }

  // 1. Strip trailing parenthetical citation/qualifier (`... (Spec A, Decision B).`)
  const withoutTrailingParen = first
    .replace(/\s*(?:\([^()]*\)|（[^（）]*）)\s*[.!?。！？।॥؟]?$/u, "")
    .trim();
  if (withoutTrailingParen.length >= 24 && withoutTrailingParen.length <= budget - 1) {
    return ensureSentenceEnding(withoutTrailingParen);
  }

  // 2. Strip non-essential inline parentheticals (`... (for example, ...) ...`)
  const withoutInlineParens = first
    .replace(/\s*\([^()]{8,}\)/gu, "")
    .replace(/\s+,/gu, ",")
    .replace(/\s{2,}/gu, " ")
    .trim();
  if (withoutInlineParens.length >= 24 && withoutInlineParens.length <= budget - 1) {
    return ensureSentenceEnding(withoutInlineParens);
  }

  // 3. Snap cleanly to the last complete clause boundary within budget (never `...` / `…`)
  const working = withoutInlineParens.length >= 32 ? withoutInlineParens : first;
  const slice = working.slice(0, budget - 1);
  for (const sep of ["; ", " · ", ": ", ", ", "；", "：", "，", "、", "، "]) {
    const sepIdx = slice.lastIndexOf(sep);
    if (sepIdx >= 36) {
      const clause = slice.slice(0, sepIdx).replace(TRAILING_DANGLING_WORD_RE, "").trim();
      if (clause.length >= 24) {
        return ensureSentenceEnding(clause);
      }
    }
  }

  // 4. Word-boundary fallback with dangling-connector trim and clean period ending
  const lastSpace = slice.lastIndexOf(" ");
  const wordSafe = (lastSpace >= 24 ? slice.slice(0, lastSpace) : slice)
    .replace(TRAILING_DANGLING_WORD_RE, "")
    .trim();
  return ensureSentenceEnding(wordSafe.length > 0 ? wordSafe : slice);
}

function summarizeKeyPointSentence(rawText: string, catalogIndex?: NodeTitleIndex): string {
  return snapExcerptToCompleteSentences(rawText, KEY_POINT_MAX_CHARS, catalogIndex);
}

/**
 * Extracts table-of-contents headings (`##` / `###`) with deterministic `anchorId`s matching
 * `RichMarkdownArticle` (`WOS-27` Read-Along TOC spine).
 */
export function extractTocHeadings(
  markdown: string,
  options: {
    readonly stripLeadingH1?: boolean;
    readonly maxLevel?: 2 | 3 | 4;
    readonly catalogIndex?: NodeTitleIndex;
  } = {},
): readonly DocumentTocHeading[] {
  const maxLevel = options.maxLevel ?? 3;
  const blocks = scanDocumentBlocks(markdown, options.stripLeadingH1 ?? true);
  const headings: DocumentTocHeading[] = [];

  for (const block of blocks) {
    if (block.kind !== "heading" || block.headingLevel === undefined) {
      continue;
    }
    if (block.headingLevel < 2 || block.headingLevel > maxLevel) {
      continue;
    }
    const cleanTitle = stripMarkdownInlineFormatting(block.text, options.catalogIndex);
    if (cleanTitle.length === 0) {
      continue;
    }
    headings.push({
      anchorId: block.anchorId,
      level: block.headingLevel as 2 | 3 | 4,
      title: cleanTitle,
      blockIndex: block.blockIndex,
    });
  }

  return headings;
}

/**
 * Extracts concise, numbered, paragraph-anchored `Key points` from a document's Markdown body
 * (with optional `l1Digest` fallback) so clicking `Jump ↵` in `Read` mode scrolls directly to
 * and highlights the backing `##` section or paragraph (`WOS-25` / `WOS-27`).
 */
export function extractAnchoredKeyPoints(
  options: ExtractAnchoredKeyPointsOptions,
): readonly ParagraphAnchoredKeyPoint[] {
  const maxPoints = Math.min(10, Math.max(1, Math.trunc(options.maxPoints ?? 5)));
  const blocks = scanDocumentBlocks(options.bodyMarkdown, true);

  interface CandidateTakeaway {
    readonly text: string;
    readonly anchorId: string;
    readonly sectionTitle: string;
    readonly blockIndex: number;
    readonly paragraphIndex: number;
    readonly priority: number;
  }

  const sectionLeads: CandidateTakeaway[] = [];
  const sectionSubpoints: CandidateTakeaway[] = [];

  let currentSectionAnchor: string | null = null;
  let currentSectionTitle = "Overview";
  let currentSectionBlockIndex = 0;
  let capturedLeadForCurrentSection = false;

  for (const block of blocks) {
    if (block.kind === "heading" && block.headingLevel !== undefined && block.headingLevel <= 3) {
      currentSectionAnchor = block.anchorId;
      currentSectionTitle =
        stripMarkdownInlineFormatting(block.text, options.catalogIndex) || "Section";
      currentSectionBlockIndex = block.blockIndex;
      capturedLeadForCurrentSection = false;
      continue;
    }

    if (block.kind === "paragraph" || block.kind === "quote") {
      const sentence = summarizeKeyPointSentence(block.text, options.catalogIndex);
      if (sentence.length < 18) {
        continue;
      }
      // Skip pure introductory stubs ending in ":" (e.g. "We adopt Hybrid Split-Plane Storage:")
      const isStubColon = /:\s*\.?$/u.test(block.text.trim()) && block.text.trim().length < 90;
      const targetAnchor = currentSectionAnchor ?? block.anchorId;
      const targetBlockIdx =
        currentSectionAnchor !== null ? currentSectionBlockIndex : block.blockIndex;

      if (!capturedLeadForCurrentSection && !isStubColon) {
        capturedLeadForCurrentSection = true;
        sectionLeads.push({
          text: sentence,
          anchorId: targetAnchor,
          sectionTitle: currentSectionTitle,
          blockIndex: targetBlockIdx,
          paragraphIndex: block.blockIndex,
          priority: 1,
        });
      } else if (!isStubColon) {
        sectionSubpoints.push({
          text: sentence,
          anchorId: block.anchorId,
          sectionTitle: currentSectionTitle,
          blockIndex: block.blockIndex,
          paragraphIndex: block.blockIndex,
          priority: 2,
        });
      }
      continue;
    }

    if (block.kind === "list" && block.listItems && block.listItems.length > 0) {
      for (let itemIdx = 0; itemIdx < block.listItems.length; itemIdx += 1) {
        const sentence = summarizeKeyPointSentence(
          block.listItems[itemIdx] ?? "",
          options.catalogIndex,
        );
        if (sentence.length < 16) {
          continue;
        }
        const targetAnchor = currentSectionAnchor ?? block.anchorId;
        const targetBlockIdx =
          currentSectionAnchor !== null ? currentSectionBlockIndex : block.blockIndex;

        if (!capturedLeadForCurrentSection && itemIdx === 0) {
          capturedLeadForCurrentSection = true;
          sectionLeads.push({
            text: sentence,
            anchorId: targetAnchor,
            sectionTitle: currentSectionTitle,
            blockIndex: targetBlockIdx,
            paragraphIndex: block.blockIndex,
            priority: 1,
          });
        } else {
          sectionSubpoints.push({
            text: sentence,
            anchorId: targetAnchor,
            sectionTitle: currentSectionTitle,
            blockIndex: block.blockIndex,
            paragraphIndex: block.blockIndex,
            priority: 2,
          });
        }
      }
    }
  }

  const combined = [...sectionLeads, ...sectionSubpoints];
  const selected: CandidateTakeaway[] = [];
  const seenNormalized = new Set<string>();

  for (const candidate of combined) {
    if (selected.length >= maxPoints) {
      break;
    }
    const norm = candidate.text.toLowerCase();
    if (seenNormalized.has(norm)) {
      continue;
    }
    seenNormalized.add(norm);
    selected.push(candidate);
  }

  // Sort chosen takeaways back into natural top-to-bottom document reading order
  selected.sort(
    (left, right) =>
      left.paragraphIndex - right.paragraphIndex || left.blockIndex - right.blockIndex,
  );

  if (selected.length > 0) {
    return selected.map((item, idx) => ({
      number: idx + 1,
      text: item.text,
      anchorId: item.anchorId,
      sectionTitle: item.sectionTitle,
      blockIndex: item.blockIndex,
      paragraphIndex: item.paragraphIndex,
    }));
  }

  // Fallback to `l1Digest` lines when body prose has zero substantive paragraphs
  if (options.l1Digest && options.l1Digest.trim().length > 0) {
    const fallbackAnchor = blocks[0]?.anchorId ?? blockAnchorId(0);
    const digestLines = options.l1Digest
      .split(/\r?\n/u)
      .map((line) =>
        summarizeKeyPointSentence(
          line.replace(/^[-*•]\s+/u, "").replace(/^\[[^\]]+\]\s*/u, ""),
          options.catalogIndex,
        ),
      )
      .filter((line) => line.length >= 16);

    return digestLines.slice(0, maxPoints).map((text, idx) => ({
      number: idx + 1,
      text,
      anchorId: fallbackAnchor,
      sectionTitle: "Overview",
      blockIndex: 0,
      paragraphIndex: 0,
    }));
  }

  return [];
}

/**
 * Estimates remaining reading time in whole minutes for tabular-numeral `X min left` displays.
 * Assumes ~220 words (~290 UTF-8 tokens) per minute; returns `0` once `scrollProgress >= 0.98`.
 */
export function estimateReadingMinutesLeft(
  l2Tokens: number,
  scrollProgress = 0,
): number {
  const clampedProgress = Number.isFinite(scrollProgress)
    ? Math.min(1, Math.max(0, scrollProgress))
    : 0;
  if (clampedProgress >= 0.98 || !Number.isFinite(l2Tokens) || l2Tokens <= 0) {
    return 0;
  }
  const remainingTokens = l2Tokens * (1 - clampedProgress);
  return Math.max(1, Math.ceil(remainingTokens / 290));
}

// ============================================================================
// Scopes, Invariants & Link Verb Humanizers
// ============================================================================

export interface GroupedHumanScopes {
  readonly domains: readonly string[];
  readonly surfaces: readonly string[];
  readonly paths: readonly string[];
  readonly gates: readonly string[];
  readonly other: readonly string[];
}

export function groupScopesForHumans(scopes: readonly ScopeSelector[]): GroupedHumanScopes {
  const domains: string[] = [];
  const surfaces: string[] = [];
  const paths: string[] = [];
  const gates: string[] = [];
  const other: string[] = [];

  for (const selector of scopes) {
    const colon = selector.indexOf(":");
    if (colon <= 0) {
      other.push(selector);
      continue;
    }
    const ns = selector.slice(0, colon);
    const val = selector.slice(colon + 1);
    if (ns === "domain") domains.push(val);
    else if (ns === "surface") surfaces.push(val);
    else if (ns === "path") paths.push(val);
    else if (ns === "gate") gates.push(val);
    else other.push(selector);
  }

  return { domains, surfaces, paths, gates, other };
}

export function humanizeInvariantKey(rawKey: string): string {
  const spaced = rawKey.replace(/[_-]+/gu, " ").trim();
  if (spaced.length === 0) return rawKey;
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

export function formatInvariantValue(value: unknown): string {
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(", ");
  }
  return String(value);
}

export function humanizeLinkVerb(
  verb: LinkVerb,
  direction: "outbound" | "inbound" = "outbound",
): string {
  if (direction === "inbound") {
    switch (verb) {
      case "derives-from":
        return "Built upon by";
      case "constrains":
        return "Governed by";
      case "supersedes":
        return "Superseded by";
      case "addresses":
        return "Addressed by";
      case "supports":
        return "Supported by";
      case "challenges":
        return "Challenged by";
      case "contradicts":
        return "Contradicted by";
      case "tracked-by":
        return "Tracked in";
    }
  }
  switch (verb) {
    case "derives-from":
      return "Builds on";
    case "constrains":
      return "Governs";
    case "supersedes":
      return "Replaces";
    case "addresses":
      return "Addresses";
    case "supports":
      return "Supports";
    case "challenges":
      return "Challenges";
    case "contradicts":
      return "Conflicts with";
    case "tracked-by":
      return "Tracked in";
  }
}

export function formatExternalWorkRef(uri: string): string {
  const linearMatch = /^linear:\/\/(.+)$/iu.exec(uri.trim());
  if (linearMatch?.[1]) {
    return `Linear ${linearMatch[1].toUpperCase()}`;
  }
  return uri;
}
