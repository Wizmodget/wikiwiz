/**
 * Linear Execution Adapter (`linear://` V1) — `WOS-17` (`Cut 3`).
 *
 * Implements `FullExecutionAdapterContract` from
 * `packages/core/src/contracts/execution.ts` as the V1 bridge between WikiWiz and Linear,
 * per `wiki/architecture/arch-federated-context-and-execution-seam.md` §3 ("The Execution
 * Seam") and `wiki/specs/spec-context-compiler-and-metabolism.md` §2 Speed 1/Speed 2:
 *
 * - `resolveWorkRefs` — live tracker state for `tracked-by` edges (Lineage Radar overlays,
 *   Weekly Gardener `delivery`-drift audits).
 * - `listCompletedReceipts` — immutable post-close receipts from newly `Done` issues and
 *   `Completed` cut-line projects (Daily Receipt Harvester inputs).
 * - `listEscalationThreads` — `[NEEDS FRONTIER]` circuit-breaker threads (`AGENTS.md` §3 Rule 4).
 * - `fileQuarantinedFinding` — `[Triage]` + `finding` findings filed exclusively into `Backlog`
 *   (`AGENTS.md` §6 / `spec-context-compiler-and-metabolism` §2 Speed 2 Quarantined Escalation).
 *
 * Hard invariants:
 * - No network I/O unless a caller injects no transport (live transport is lazy); unit and
 *   adversarial tests pass a fake `LinearGraphQLTransport` and stay 100% offline.
 * - Quarantine filings never enter `Todo`/`In Progress`, are never self-routed as
 *   `[Economy]`/`[Frontier]`, and always carry the `finding` + `wikiwiz` labels.
 * - Every tracker/transport failure surfaces as `LinearGraphQLError` naming the originating
 *   operation; contract-level input validation (`sanitizeQuarantinedFindingTitle`) and abort
 *   signals keep their own canonical error types.
 */

import {
  isExecutionStateType,
  parseLinearWorkRef,
  sanitizeQuarantinedFindingLabels,
  sanitizeQuarantinedFindingTitle,
} from "../contracts/execution.js";
import type {
  CompletedWorkReceipt,
  EscalationThreadReceipt,
  ExecutionScanWindow,
  ExecutionStateType,
  ExecutionWorkRef,
  FullExecutionAdapterContract,
  QuarantinedFindingReceipt,
  QuarantinedFindingSubmission,
  ResolvedExecutionWorkRef,
} from "../contracts/execution.js";
import type { ModelTier } from "../contracts/ontology.js";
import type { ProvenanceRef } from "../contracts/proposals.js";
import {
  LinearGraphQLError,
  MAX_LINEAR_PAGE_SIZE,
  clampInteger,
  createLinearGraphQLClient,
  isRecord,
  throwIfAborted,
} from "./linear-graphql-client.js";
import type {
  LinearGraphQLClient,
  LinearGraphQLClientOptions,
} from "./linear-graphql-client.js";

/** Canonical `[NEEDS FRONTIER]` circuit-breaker marker (`AGENTS.md` §3 Rule 4). */
export const LINEAR_ESCALATION_MARKER = "[NEEDS FRONTIER]";

/** Open workflow-state types scanned for `dedupKey` coalescing before a filing. */
const OPEN_DEDUPE_STATE_TYPES = ["triage", "backlog", "unstarted", "started"] as const;

/** `tier:*` routing labels harvested into `ModelTier` (vendor-neutral, `principles-core-philosophy` §5). */
const TIER_LABELS: Readonly<Record<string, ModelTier>> = {
  "tier:frontier": "frontier",
  "tier:economy": "economy",
};

/** Linear `ProjectStatus.type` -> locked `ExecutionStateType` projection. */
const PROJECT_STATE_TYPE_MAP: Readonly<Record<string, ExecutionStateType>> = {
  backlog: "backlog",
  planned: "unstarted",
  started: "started",
  paused: "started",
  completed: "completed",
  canceled: "canceled",
};

const ISSUE_REF_FIELDS = `id
    identifier
    title
    description
    url
    updatedAt
    completedAt
    state { id name type }
    labels { nodes { id name } }
    project { id identifier name }
    inverseRelations(first: 50) { nodes { id type issue { identifier } } }`;

const PROJECT_REF_FIELDS = `id
    identifier
    name
    description
    url
    updatedAt
    completedAt
    status { id name type }
    labels { nodes { id name } }`;

const COMMENT_FIELDS = `id
      body
      createdAt
      updatedAt
      url
      user { name }
      botActor { name }`;

const RESOLVE_ISSUES_QUERY = `query ResolveLinearIssues($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after) {
    nodes { ${ISSUE_REF_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;

const RESOLVE_PROJECTS_QUERY = `query ResolveLinearProjects($filter: ProjectFilter!, $first: Int!, $after: String) {
  projects(filter: $filter, first: $first, after: $after) {
    nodes { ${PROJECT_REF_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;

/* -------------------------------------------------------------------------------------------- */
/* Completed-scan complexity budget (`WOS-79`)                                                   */
/* -------------------------------------------------------------------------------------------- */

/**
 * Linear rejects any single GraphQL query whose weighted complexity exceeds this many points
 * (`Query is too complex: <requested> > 10000`). It is a hard server-side cap, not a soft target:
 * the request fails before a single receipt is returned and the `Sweeper` records
 * `status: "failed"` in `.wikiwiz/telemetry.sqlite#metabolism_runs`.
 *
 * Completed scans embed a `comments` connection per record for closing-receipt selection, so their
 * page size and comment window are the two knobs that decide whether a live sweep fits under the
 * ceiling. Both are pinned by offline tests (`linear-adapter.adversarial.test.ts`): a query-shape
 * or budget regression fails there long before a human clicks `Sweep`.
 */
export const LINEAR_GRAPHQL_COMPLEXITY_CEILING = 10_000 as const;

/**
 * Page size for `CompletedLinearProjects` (still clamped by the client's configured page size).
 *
 * A completed project embeds {@link COMPLETED_PROJECT_COMMENTS_WINDOW} comments; at the previous
 * `first: 50` plus `comments(last: 50)` the page measured 12,505 points live and failed outright.
 */
export const COMPLETED_PROJECTS_PAGE_SIZE = 10;

/**
 * `comments` window embedded per completed project.
 *
 * Closing-receipt selection only ever returns the *latest* comment that names a commit or reads
 * like a landing receipt, so the newest window is sufficient; `last: 50` was pure complexity with
 * no selection benefit.
 */
export const COMPLETED_PROJECT_COMMENTS_WINDOW = 15;

/** Page size for `CompletedLinearIssues` — symmetric with the project budget above. */
export const COMPLETED_ISSUES_PAGE_SIZE = 10;

/** `comments` window embedded per completed issue (same closing-receipt rationale as projects). */
export const COMPLETED_ISSUES_COMMENTS_WINDOW = 15;

/**
 * Completed-issue selection.
 *
 * Identical to {@link ISSUE_REF_FIELDS} minus `inverseRelations(first: 50)`: completed receipts
 * never read blocking relations (only `resolveWorkRefs` does), and that nested connection alone
 * costs `50 × 7` points per issue against the complexity ceiling.
 */
const COMPLETED_ISSUE_REF_FIELDS = `id
    identifier
    title
    description
    url
    updatedAt
    completedAt
    state { id name type }
    labels { nodes { id name } }
    project { id identifier name }`;

/** Exported for the static query-shape and complexity-budget tests (`WOS-79`). */
export const COMPLETED_ISSUES_QUERY = `query CompletedLinearIssues($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after) {
    nodes {
      ${COMPLETED_ISSUE_REF_FIELDS}
      comments(last: ${COMPLETED_ISSUES_COMMENTS_WINDOW}) { nodes { ${COMMENT_FIELDS} } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** Exported for the static query-shape and complexity-budget tests (`WOS-79`). */
export const COMPLETED_PROJECTS_QUERY = `query CompletedLinearProjects($filter: ProjectFilter!, $first: Int!, $after: String) {
  projects(filter: $filter, first: $first, after: $after, orderBy: updatedAt) {
    nodes {
      ${PROJECT_REF_FIELDS}
      comments(last: ${COMPLETED_PROJECT_COMMENTS_WINDOW}) { nodes { ${COMMENT_FIELDS} } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const ESCALATION_COMMENTS_QUERY = `query LinearEscalationComments($filter: CommentFilter!, $first: Int!, $after: String) {
  comments(filter: $filter, first: $first, after: $after, orderBy: createdAt) {
    nodes {
      ${COMMENT_FIELDS}
      issue { id identifier title url state { id name type } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const OPEN_QUARANTINE_ISSUES_QUERY = `query OpenQuarantineIssues($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after) {
    nodes { id identifier title description url state { id name type } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const TEAM_QUARANTINE_CONTEXT_QUERY = `query TeamQuarantineContext($teamKey: String!) {
  teams(filter: { key: { eq: $teamKey } }) {
    nodes {
      id
      key
      name
      states(first: 20) { nodes { id name type } }
      labels(first: 100) { nodes { id name } }
    }
  }
}`;

const CREATE_LINEAR_LABEL_MUTATION = `mutation CreateLinearLabel($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) {
    success
    issueLabel { id name }
  }
}`;

const RESOLVE_PROJECT_BY_REF_QUERY = `query ResolveQuarantineProject($filter: ProjectFilter!, $first: Int!, $after: String) {
  projects(filter: $filter, first: $first, after: $after) {
    nodes { id identifier }
    pageInfo { hasNextPage endCursor }
  }
}`;

const CREATE_QUARANTINED_FINDING_MUTATION = `mutation CreateQuarantinedFinding($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
    issue { id identifier title url state { id name type } }
  }
}`;

/** Injected options for {@link LinearExecutionAdapter}; identical seam as the client. */
export interface LinearExecutionAdapterOptions extends LinearGraphQLClientOptions {}

/** A comment projected for closing-receipt selection. */
export interface LinearReceiptComment {
  readonly id: string;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly url: string | null;
  readonly author: string | null;
}

/* -------------------------------------------------------------------------------------------- */
/* Defensive GraphQL payload readers                                                             */
/* -------------------------------------------------------------------------------------------- */

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asRecordOrNull(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function asArrayOrNull(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/** Extracts `connection.nodes` as raw entries, returning `null` when the shape is malformed. */
function connectionNodes(value: unknown): readonly unknown[] | null {
  const connection = asRecordOrNull(value);
  if (connection === null) {
    return null;
  }
  return asArrayOrNull(connection.nodes);
}

interface LinearPageInfo {
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

/** Reads `{ nodes, pageInfo }` from one GraphQL connection, throwing on malformed shapes. */
function readConnection(
  data: unknown,
  key: string,
  operation: string,
): { readonly nodes: readonly unknown[]; readonly pageInfo: LinearPageInfo } {
  if (!isRecord(data)) {
    throw new LinearGraphQLError(
      `Linear GraphQL ${operation} returned a non-object \`data\` payload.`,
      { operation },
    );
  }
  const connection = asRecordOrNull(data[key]);
  if (connection === null) {
    throw new LinearGraphQLError(
      `Linear GraphQL ${operation} response is missing the \`${key}\` connection.`,
      { operation },
    );
  }
  const nodes = asArrayOrNull(connection.nodes);
  if (nodes === null) {
    throw new LinearGraphQLError(
      `Linear GraphQL ${operation} response is missing \`${key}.nodes\`.`,
      { operation },
    );
  }
  const rawPageInfo = asRecordOrNull(connection.pageInfo);
  const hasNextPage = rawPageInfo?.hasNextPage === true;
  const endCursor = asString(rawPageInfo?.endCursor ?? null);
  return {
    nodes: nodes.filter((node): node is Record<string, unknown> => isRecord(node)),
    pageInfo: { hasNextPage, endCursor },
  };
}

interface LinearStateView {
  readonly name: string;
  readonly type: string;
}

function readState(node: Record<string, unknown>): LinearStateView | null {
  // Issues expose a workflow `state`; projects expose a `status` (ProjectStatus). The
  // legacy `state` fallback keeps older payloads and offline fixtures readable.
  const state = asRecordOrNull(node.status) ?? asRecordOrNull(node.state);
  if (state === null) {
    return null;
  }
  return {
    name: asString(state.name) ?? "",
    type: asString(state.type) ?? "",
  };
}

/** Projects an issue workflow-state type into the locked `ExecutionStateType`. */
function normalizeIssueStateType(raw: string | undefined): ExecutionStateType {
  if (raw && isExecutionStateType(raw)) {
    return raw;
  }
  return "unstarted";
}

/** Projects a `ProjectStatus.type` into the locked `ExecutionStateType`. */
function normalizeProjectStateType(raw: string | undefined): ExecutionStateType {
  if (raw) {
    const mapped = PROJECT_STATE_TYPE_MAP[raw];
    if (mapped !== undefined) {
      return mapped;
    }
    if (isExecutionStateType(raw)) {
      return raw;
    }
  }
  return "unstarted";
}

function normalizeStateType(
  raw: string | undefined,
  entityKind: "issue" | "project",
): ExecutionStateType {
  return entityKind === "project" ? normalizeProjectStateType(raw) : normalizeIssueStateType(raw);
}

function readLabelNames(node: Record<string, unknown>): readonly string[] {
  const nodes = connectionNodes(node.labels);
  if (nodes === null) {
    return [];
  }
  const names: string[] = [];
  for (const entry of nodes) {
    const label = asRecordOrNull(entry);
    const name = label === null ? null : asString(label.name);
    if (name !== null && name.length > 0) {
      names.push(name);
    }
  }
  return names;
}

function readModelTier(labels: readonly string[]): ModelTier | null {
  for (const label of labels) {
    const tier = TIER_LABELS[label.trim().toLowerCase()];
    if (tier !== undefined) {
      return tier;
    }
  }
  return null;
}

function readProjectRef(node: Record<string, unknown>): string | null {
  const project = asRecordOrNull(node.project);
  if (project === null) {
    return null;
  }
  const identifier = asString(project.identifier);
  if (identifier === null || identifier.length === 0) {
    return null;
  }
  return parseLinearWorkRef(`linear://${identifier}`)?.uri ?? null;
}

function readBlockedByRefs(node: Record<string, unknown>): readonly string[] {
  const nodes = connectionNodes(node.inverseRelations);
  if (nodes === null) {
    return [];
  }
  const refs = new Set<string>();
  for (const entry of nodes) {
    const relation = asRecordOrNull(entry);
    if (relation === null || asString(relation.type) !== "blocks") {
      continue;
    }
    const issue = asRecordOrNull(relation.issue);
    const identifier = issue === null ? null : asString(issue.identifier);
    if (identifier === null || identifier.length === 0) {
      continue;
    }
    const parsed = parseLinearWorkRef(`linear://${identifier}`);
    if (parsed !== null) {
      refs.add(parsed.uri);
    }
  }
  return [...refs].sort();
}

function readCommentNodes(node: Record<string, unknown>): readonly LinearReceiptComment[] {
  const nodes = connectionNodes(node.comments);
  if (nodes === null) {
    return [];
  }
  const comments: LinearReceiptComment[] = [];
  for (const entry of nodes) {
    const comment = asRecordOrNull(entry);
    if (comment === null) continue;
    const id = asString(comment.id);
    const body = asString(comment.body);
    const createdAt = asString(comment.createdAt);
    if (id === null || body === null || createdAt === null) continue;
    // Live Linear exposes comment authorship as `user` or `botActor`; `author` is a
    // tolerant fallback for older payloads and offline fixtures.
    const user = asRecordOrNull(comment.user);
    const botActor = asRecordOrNull(comment.botActor);
    const legacyAuthor = asRecordOrNull(comment.author);
    const authorName =
      (user === null ? null : asString(user.name)) ??
      (botActor === null ? null : asString(botActor.name)) ??
      (legacyAuthor === null ? null : asString(legacyAuthor.name));
    comments.push({
      id,
      body,
      createdAt,
      updatedAt: asString(comment.updatedAt) ?? createdAt,
      url: asString(comment.url),
      author: authorName,
    });
  }
  return comments;
}

/* -------------------------------------------------------------------------------------------- */
/* Text extraction & quarantine formatting helpers                                               */
/* -------------------------------------------------------------------------------------------- */

const COMMIT_SHA_PATTERN = /\b(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\b/gi;
const BRANCH_CANDIDATE_PATTERN = /\b[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+\b/g;

/** File-tree roots that must never be mistaken for branch names in prose. */
const FILE_TREE_ROOTS = new Set([
  "apps",
  "dist",
  "docs",
  "node_modules",
  "packages",
  "scripts",
  "src",
  "test",
  "tests",
  "wiki",
  ".github",
  ".worktrees",
]);

const FILE_EXTENSION_PATTERN = /\.(?:[cm]?[jt]sx?|json|md|markdown|sh|bash|ya?ml|sqlite|css|html|txt|lock|toml)$/i;

const CLOSING_RECEIPT_PATTERNS: readonly RegExp[] = [
  /\blanded\b/i,
  /\bmerged?\b/i,
  /\bclos(?:es|ed)\b/i,
  /\bverif(?:y|ied|ication)\b/i,
];

/**
 * Extracts short or full Git commit SHAs from free-form Markdown.
 *
 * Requires 7-40 hex characters containing at least one decimal digit (which rejects hex-only
 * English words such as `deadbeef`/`added`). All-digit runs are only accepted at Git's short
 * (`7`) or full (`40`) length when quoted as an explicit SHA (inside a code span or after
 * `@`), so ISO dates (`20261127`) and stray numbers are still rejected. Deduped
 * case-insensitively, lowercased, first-appearance order.
 */
export function extractCommitShas(text: string): readonly string[] {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const shas: string[] = [];
  COMMIT_SHA_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(COMMIT_SHA_PATTERN)) {
    const candidate = match[0].toLowerCase();
    if (candidate.length < 7 || candidate.length > 40) continue;
    if (!/[0-9]/.test(candidate)) continue;
    if (/^[0-9]+$/.test(candidate)) {
      // All-digit SHA: plausible only at Git's short/full lengths and in explicit SHA context.
      const matchIndex = match.index ?? 0;
      const preceding = matchIndex > 0 ? text[matchIndex - 1] : "";
      const quotedAsSha = preceding === "`" || preceding === "@";
      const gitPlausibleLength = candidate.length === 7 || candidate.length === 40;
      if (!quotedAsSha || !gitPlausibleLength) continue;
    }
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    shas.push(candidate);
  }
  return shas;
}

/**
 * Extracts feature branch names (e.g. `dev/wos-12-...`) from free-form Markdown.
 *
 * Requires at least one `/` separator and rejects URL/scheme tokens, scope prefixes
 * (`@wikiwiz/cli`), absolute or relative paths, file-tree prose (`packages/core/src`,
 * `dist/...`, `foo.ts`), numeric ratios (`82/82`), and unstructured prose pairs
 * (`cold/warm`) unless the candidate is wrapped in a Markdown code span. Deduped,
 * first-appearance order.
 */
export function extractBranchNames(text: string): readonly string[] {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const branches: string[] = [];
  BRANCH_CANDIDATE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(BRANCH_CANDIDATE_PATTERN)) {
    const candidate = match[0];
    const matchIndex = match.index ?? 0;
    // `@scope/pkg` is an npm package spec and `://host/a/b` is a URL path — never branches.
    const preceding = matchIndex > 0 ? text[matchIndex - 1] : "";
    if (preceding === "@" || preceding === "/" || preceding === ":") continue;
    if (candidate.length < 3) continue;
    if (candidate.includes("//")) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) continue;
    const segments = candidate.split("/");
    if (segments.some((segment) => segment.length === 0)) continue;
    const root = segments[0].toLowerCase();
    if (FILE_TREE_ROOTS.has(root)) continue;
    const lastSegment = segments[segments.length - 1];
    if (lastSegment === undefined || FILE_EXTENSION_PATTERN.test(lastSegment)) continue;
    // Ratios such as `82/82` and prose pairs such as `cold/warm` are not branch names.
    if (segments.every((segment) => /^[0-9]+$/.test(segment))) continue;
    // Receipts quote branch names in code spans; otherwise require a hyphen/underscore
    // segment so everyday prose (`cold/warm`, `Frontier/Economy`) is never harvested.
    const wrappedInCodeSpan =
      preceding === "`" && text[matchIndex + candidate.length] === "`";
    if (!wrappedInCodeSpan && !segments.some((segment) => /[-_]/.test(segment))) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    branches.push(candidate);
  }
  return branches;
}

/** `true` when a comment body contains the `[NEEDS FRONTIER]` circuit-breaker marker. */
export function isEscalationComment(body: string): boolean {
  if (typeof body !== "string") {
    return false;
  }
  return body.toLowerCase().includes(LINEAR_ESCALATION_MARKER.toLowerCase());
}

/**
 * Selects the closing verification receipt from a `Done` issue's comment thread.
 *
 * Picks the latest comment that reads like a landing/verification receipt; returns `null`
 * when no comment qualifies (the contract permits a missing closing receipt).
 */
export function selectClosingReceiptComment(
  comments: readonly LinearReceiptComment[],
): LinearReceiptComment | null {
  const ordered = [...comments].sort((left, right) => {
    const delta = Date.parse(left.createdAt) - Date.parse(right.createdAt);
    if (Number.isFinite(delta) && delta !== 0) {
      return delta;
    }
    return left.id.localeCompare(right.id);
  });
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const comment = ordered[index];
    if (comment === undefined) continue;
    const body = comment.body;
    if (extractCommitShas(body).length > 0) {
      return comment;
    }
    if (CLOSING_RECEIPT_PATTERNS.some((pattern) => pattern.test(body))) {
      return comment;
    }
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Exact-token `dedupKey` membership test.
 *
 * A plain substring test would let a shorter key (`drift:x`) coalesce onto a longer,
 * unrelated finding (`drift:xy`). Keys are bounded by non-token characters (`[A-Za-z0-9_:-]`
 * are treated as token characters), so quoted/inline keys in Agent notes still match.
 */
function containsDedupToken(haystack: string, dedupKey: string): boolean {
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_:-])${escapeRegExp(dedupKey)}(?![A-Za-z0-9_:-])`,
  );
  return pattern.test(haystack);
}

function formatProvenanceRefs(refs: readonly ProvenanceRef[]): string {
  return refs
    .map((ref) => (ref.excerpt === undefined ? `\`${ref.uri}\` (${ref.kind})` : `\`${ref.uri}\` (${ref.kind}): ${ref.excerpt}`))
    .join(", ");
}

/**
 * Renders the deterministic issue description for a quarantined finding.
 *
 * The `>>> Agent notes` block always carries the `dedupKey` (so the next gardener run can
 * coalesce idempotently), the quarantine rationale, provenance, and advisory write scopes.
 */
export function buildQuarantinedFindingDescription(
  submission: QuarantinedFindingSubmission,
): string {
  const parts: string[] = [submission.descriptionMarkdown.trim(), "", ">>> Agent notes", ""];
  parts.push(`* **Dedup key:** \`${submission.dedupKey.trim()}\``);
  parts.push(
    "* **Quarantine:** filed into `Backlog` as `[Triage]` with the `finding` + `wikiwiz` labels — never self-routed as `[Economy]` or `[Frontier]` (`AGENTS.md` §6).",
  );
  if (submission.provenanceRefs.length > 0) {
    parts.push(`* **Provenance:** ${formatProvenanceRefs(submission.provenanceRefs)}`);
  }
  const writeScopes = submission.writeScopes ?? [];
  if (writeScopes.length > 0) {
    parts.push(`* **Write scopes:** ${writeScopes.map((scope) => `\`${scope}\``).join(", ")}`);
  }
  parts.push("", ">>>");
  return parts.join("\n");
}

/* -------------------------------------------------------------------------------------------- */
/* Scan window normalization                                                                     */
/* -------------------------------------------------------------------------------------------- */

interface NormalizedScanWindow {
  readonly teamKey: string;
  readonly sinceIso: string | null;
  readonly untilIso: string;
  readonly sinceMs: number | null;
  readonly untilMs: number;
  readonly limit: number;
}

function parseIsoInstant(value: string, field: "sinceIso" | "untilIso", operation: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new LinearGraphQLError(
      `Linear ${operation} received an invalid \`${field}\` (${JSON.stringify(value)}); expected an ISO-8601 instant.`,
      { operation },
    );
  }
  return parsed;
}

function normalizeScanWindow(
  window: ExecutionScanWindow,
  operation: string,
  fallbackLimit: number,
): NormalizedScanWindow {
  const teamKey = typeof window.teamKey === "string" ? window.teamKey.trim() : "";
  if (teamKey.length === 0) {
    throw new LinearGraphQLError(`Linear ${operation} requires a non-empty \`teamKey\`.`, {
      operation,
    });
  }
  const untilIso = typeof window.untilIso === "string" ? window.untilIso : "";
  const untilMs = parseIsoInstant(untilIso, "untilIso", operation);
  let sinceIso: string | null = null;
  let sinceMs: number | null = null;
  if (window.sinceIso !== undefined && window.sinceIso !== null) {
    sinceIso = window.sinceIso;
    sinceMs = parseIsoInstant(sinceIso, "sinceIso", operation);
  }
  const limit = clampInteger(window.limit, fallbackLimit, 1, MAX_LINEAR_PAGE_SIZE);
  return { teamKey, sinceIso, untilIso, sinceMs, untilMs, limit };
}

/** `(sinceIso, untilIso]` membership test; unparseable instants are excluded. */
function isWithinWindow(timestamp: string, window: NormalizedScanWindow): boolean {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) {
    return false;
  }
  if (parsed > window.untilMs) {
    return false;
  }
  if (window.sinceMs !== null && parsed <= window.sinceMs) {
    return false;
  }
  return true;
}

/* -------------------------------------------------------------------------------------------- */
/* Adapter                                                                                       */
/* -------------------------------------------------------------------------------------------- */

/**
 * V1 `linear://` execution adapter.
 *
 * All methods are transport-injected and therefore fully unit-testable offline. Pagination is
 * bounded by `client.maxPages` and always terminates; a connection that claims
 * `hasNextPage: true` without advancing its cursor is treated as exhausted (defensive against
 * a misbehaving tracker, never an infinite loop).
 */
export class LinearExecutionAdapter implements FullExecutionAdapterContract {
  readonly scheme = "linear" as const;

  readonly #client: LinearGraphQLClient;

  constructor(options?: LinearExecutionAdapterOptions) {
    this.#client = createLinearGraphQLClient(options);
  }

  /** Canonical `linear://` parser (delegates to the locked Cut 3 contract). */
  parseWorkRef(uri: string): ExecutionWorkRef | null {
    return parseLinearWorkRef(uri);
  }

  async resolveWorkRefs(
    uris: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<ReadonlyMap<string, ResolvedExecutionWorkRef>> {
    const signal = options?.signal;
    const resolved = new Map<string, ResolvedExecutionWorkRef>();
    const issueRefs = new Map<string, ExecutionWorkRef>();
    const projectRefs = new Map<string, ExecutionWorkRef>();
    for (const uri of uris ?? []) {
      const parsed = parseLinearWorkRef(uri);
      if (parsed === null) {
        continue;
      }
      if (parsed.entityKind === "project") {
        projectRefs.set(parsed.uri, parsed);
      } else {
        issueRefs.set(parsed.uri, parsed);
      }
    }
    throwIfAborted(signal);
    if (issueRefs.size > 0) {
      const nodes = await this.#paginate(
        "ResolveLinearIssues",
        RESOLVE_ISSUES_QUERY,
        (cursor) => ({
          filter: {
            or: [...issueRefs.values()].map((ref) => ({
              team: { key: { eq: ref.teamKey ?? "" } },
              number: { eq: ref.number ?? 0 },
            })),
          },
          first: this.#client.pageSize,
          after: cursor,
        }),
        signal,
        "issues",
      );
      for (const node of nodes) {
        const mapped = mapIssueToResolvedWorkRef(node);
        if (mapped !== null) {
          resolved.set(mapped.uri, mapped);
        }
      }
    }
    if (projectRefs.size > 0) {
      const nodes = await this.#paginate(
        "ResolveLinearProjects",
        RESOLVE_PROJECTS_QUERY,
        (cursor) => ({
          filter: {
            // `ProjectFilter` has no `identifier` field on the live schema; scope the
            // batch by lead team (deduped) and match canonical `P-<TEAM>-<n>` identifiers
            // client-side.
            or: [...new Set([...projectRefs.values()].map((ref) => ref.teamKey ?? ""))].map(
              (teamKey) => ({ leadTeam: { key: { eq: teamKey } } }),
            ),
          },
          first: this.#client.pageSize,
          after: cursor,
        }),
        signal,
        "projects",
      );
      for (const node of nodes) {
        const mapped = mapProjectToResolvedWorkRef(node);
        if (mapped !== null) {
          resolved.set(mapped.uri, mapped);
        }
      }
    }
    // Only return refs that were actually requested (defensive against broad server filters).
    const requested = new Set([...issueRefs.keys(), ...projectRefs.keys()]);
    return new Map([...resolved].filter(([uri]) => requested.has(uri)));
  }

  async listCompletedReceipts(
    window: ExecutionScanWindow,
  ): Promise<readonly CompletedWorkReceipt[]> {
    const normalized = normalizeScanWindow(window, "listCompletedReceipts", this.#client.pageSize);
    const signal = window.signal;
    const completedAtFilter: Record<string, unknown> = { lte: normalized.untilIso };
    if (normalized.sinceIso !== null) {
      completedAtFilter["gt"] = normalized.sinceIso;
    }

    const issueNodes = await this.#paginate(
      "CompletedLinearIssues",
      COMPLETED_ISSUES_QUERY,
      (cursor) => ({
        filter: {
          team: { key: { eq: normalized.teamKey } },
          completedAt: completedAtFilter,
        },
        first: Math.min(this.#client.pageSize, COMPLETED_ISSUES_PAGE_SIZE),
        after: cursor,
      }),
      signal,
      "issues",
    );
    const projectNodes = await this.#paginate(
      "CompletedLinearProjects",
      COMPLETED_PROJECTS_QUERY,
      (cursor) => ({
        filter: {
          // `ProjectFilter` has no `team` field on the live Linear schema (`IssueFilter` does);
          // sending one makes the whole harvest fail with a 400. A project is reachable through
          // every team it is associated with, so scope by `accessibleTeams.some` rather than
          // `leadTeam`, which is only the single designated lead team.
          accessibleTeams: { some: { key: { eq: normalized.teamKey } } },
          completedAt: completedAtFilter,
        },
        first: Math.min(this.#client.pageSize, COMPLETED_PROJECTS_PAGE_SIZE),
        after: cursor,
      }),
      signal,
      "projects",
    );

    // `ExecutionScanWindow.limit` caps each entity class independently
    // ("per entity class"), so issues and projects are each sliced before merging.
    const issueReceipts: CompletedWorkReceipt[] = [];
    for (const node of issueNodes) {
      const receipt = mapIssueToCompletedReceipt(node, signal);
      if (receipt !== null && isWithinWindow(receipt.completedAt, normalized)) {
        issueReceipts.push(receipt);
      }
    }
    const projectReceipts: CompletedWorkReceipt[] = [];
    for (const node of projectNodes) {
      const receipt = mapProjectToCompletedReceipt(node);
      if (receipt !== null && isWithinWindow(receipt.completedAt, normalized)) {
        projectReceipts.push(receipt);
      }
    }
    issueReceipts.sort(compareReceipts);
    projectReceipts.sort(compareReceipts);
    return [...issueReceipts.slice(0, normalized.limit), ...projectReceipts.slice(0, normalized.limit)].sort(
      compareReceipts,
    );
  }

  async listEscalationThreads(
    window: ExecutionScanWindow,
  ): Promise<readonly EscalationThreadReceipt[]> {
    const normalized = normalizeScanWindow(window, "listEscalationThreads", this.#client.pageSize);
    const signal = window.signal;
    const createdAtFilter: Record<string, unknown> = { lte: normalized.untilIso };
    if (normalized.sinceIso !== null) {
      createdAtFilter["gt"] = normalized.sinceIso;
    }
    const nodes = await this.#paginate(
      "LinearEscalationComments",
      ESCALATION_COMMENTS_QUERY,
      (cursor) => ({
        filter: {
          issue: { team: { key: { eq: normalized.teamKey } } },
          createdAt: createdAtFilter,
        },
        first: this.#client.pageSize,
        after: cursor,
      }),
      signal,
      "comments",
    );
    const receipts: EscalationThreadReceipt[] = [];
    for (const node of nodes) {
      const receipt = mapCommentToEscalationReceipt(node);
      if (receipt !== null && isWithinWindow(receipt.createdAt, normalized)) {
        receipts.push(receipt);
      }
    }
    receipts.sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
    return receipts.slice(0, normalized.limit);
  }

  async fileQuarantinedFinding(
    submission: QuarantinedFindingSubmission,
  ): Promise<QuarantinedFindingReceipt> {
    if (!isRecord(submission)) {
      throw new LinearGraphQLError("fileQuarantinedFinding requires a submission object.", {
        operation: "fileQuarantinedFinding",
      });
    }
    const signal = submission.signal;
    const teamKey = typeof submission.teamKey === "string" ? submission.teamKey.trim() : "";
    if (teamKey.length === 0) {
      throw new LinearGraphQLError(
        "fileQuarantinedFinding requires a non-empty `teamKey`.",
        { operation: "fileQuarantinedFinding" },
      );
    }
    const dedupKey = typeof submission.dedupKey === "string" ? submission.dedupKey.trim() : "";
    if (dedupKey.length === 0) {
      throw new LinearGraphQLError(
        "fileQuarantinedFinding requires a non-empty `dedupKey` so repeated runs coalesce idempotently.",
        { operation: "fileQuarantinedFinding" },
      );
    }
    const title = sanitizeQuarantinedFindingTitle(submission.title);
    const labels = sanitizeQuarantinedFindingLabels(submission.labels);
    throwIfAborted(signal);

    const existing = await this.#findOpenFindingByDedupKey(teamKey, dedupKey, signal);
    if (existing !== null) {
      return existing;
    }
    throwIfAborted(signal);

    const team = await this.#loadTeamQuarantineContext(teamKey, signal);
    const labelIds = await this.#resolveQuarantineLabelIds(team, labels, signal);
    const projectId = await this.#resolveQuarantineProjectId(submission.projectRef, signal);
    throwIfAborted(signal);

    const input: Record<string, unknown> = {
      teamId: team.id,
      title,
      description: buildQuarantinedFindingDescription(submission),
      stateId: team.backlogStateId,
      labelIds,
    };
    if (projectId !== null) {
      input["projectId"] = projectId;
    }
    const data = await this.#client.execute<unknown>(
      "CreateQuarantinedFinding",
      CREATE_QUARANTINED_FINDING_MUTATION,
      { input },
      { signal },
    );
    throwIfAborted(signal);
    const payload = asRecordOrNull(asRecordOrNull(data)?.["issueCreate"]);
    if (payload === null || payload["success"] === false) {
      throw new LinearGraphQLError(
        "Linear issueCreate rejected the quarantined finding.",
        { operation: "CreateQuarantinedFinding" },
      );
    }
    const issue = asRecordOrNull(payload["issue"]);
    if (issue === null) {
      throw new LinearGraphQLError(
        "Linear issueCreate returned success without an `issue` payload.",
        { operation: "CreateQuarantinedFinding" },
      );
    }
    const identifier = asString(issue["identifier"]);
    const workRef = identifier === null ? null : parseLinearWorkRef(`linear://${identifier}`);
    if (workRef === null) {
      throw new LinearGraphQLError(
        `Linear issueCreate returned an unusable identifier (${JSON.stringify(identifier)}).`,
        { operation: "CreateQuarantinedFinding" },
      );
    }
    const state = readState(issue);
    const stateType = normalizeIssueStateType(state?.type);
    if (stateType !== "backlog") {
      // Quarantine invariant (`AGENTS.md` §6): a finding may only ever land in `Backlog`.
      throw new LinearGraphQLError(
        `Quarantined finding landed in \`${state?.name ?? "unknown"}\` (stateType \`${stateType}\`) instead of \`Backlog\`; refusing to report a non-quarantined receipt.`,
        { operation: "CreateQuarantinedFinding" },
      );
    }
    const receipt: QuarantinedFindingReceipt = {
      workRef,
      created: true,
      state: state?.name ?? "Backlog",
      stateType: "backlog",
      title: asString(issue["title"]) ?? title,
      dedupKey,
      ...(asString(issue["url"]) === null ? {} : { url: asString(issue["url"]) as string }),
    };
    return receipt;
  }

  /* ------------------------------------------------------------------------------------------ */
  /* Private helpers                                                                            */
  /* ------------------------------------------------------------------------------------------ */

  async #paginate(
    operation: string,
    query: string,
    buildVariables: (cursor: string | null) => Record<string, unknown>,
    signal: AbortSignal | undefined,
    connectionKey: string,
  ): Promise<readonly unknown[]> {
    const collected: unknown[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < this.#client.maxPages; page += 1) {
      throwIfAborted(signal);
      const data = await this.#client.execute<unknown>(operation, query, buildVariables(cursor), {
        signal,
      });
      throwIfAborted(signal);
      const connection = readConnection(data, connectionKey, operation);
      collected.push(...connection.nodes);
      if (!connection.pageInfo.hasNextPage) {
        return collected;
      }
      const nextCursor = connection.pageInfo.endCursor;
      if (nextCursor === null || nextCursor === cursor) {
        // A connection claiming another page without an advancing cursor is exhausted.
        return collected;
      }
      cursor = nextCursor;
    }
    return collected;
  }

  async #findOpenFindingByDedupKey(
    teamKey: string,
    dedupKey: string,
    signal: AbortSignal | undefined,
  ): Promise<QuarantinedFindingReceipt | null> {
    const nodes = await this.#paginate(
      "OpenQuarantineIssues",
      OPEN_QUARANTINE_ISSUES_QUERY,
      (cursor) => ({
        filter: {
          team: { key: { eq: teamKey } },
          state: { type: { in: [...OPEN_DEDUPE_STATE_TYPES] } },
        },
        first: this.#client.pageSize,
        after: cursor,
      }),
      signal,
      "issues",
    );
    for (const raw of nodes) {
      const node = asRecordOrNull(raw);
      if (node === null) continue;
      const dedupHaystack = `${asString(node.title) ?? ""}\n${asString(node.description) ?? ""}`;
      if (!containsDedupToken(dedupHaystack, dedupKey)) {
        continue;
      }
      const identifier = asString(node.identifier);
      const workRef = identifier === null ? null : parseLinearWorkRef(`linear://${identifier}`);
      if (workRef === null) {
        continue;
      }
      const state = readState(node);
      const receipt: QuarantinedFindingReceipt = {
        workRef,
        created: false,
        state: state?.name ?? "Backlog",
        // The locked receipt type only admits the quarantine domain (`backlog` | `triage`);
        // `state` carries the live workflow state, which a human may have advanced. The
        // quarantine state of record stays `backlog` unless the finding is in `Triage`.
        stateType: state?.type === "triage" ? "triage" : "backlog",
        title: asString(node.title) ?? "",
        dedupKey,
        ...(asString(node.url) === null ? {} : { url: asString(node.url) as string }),
      };
      return receipt;
    }
    return null;
  }

  async #loadTeamQuarantineContext(
    teamKey: string,
    signal: AbortSignal | undefined,
  ): Promise<{
    readonly id: string;
    readonly backlogStateId: string;
    readonly labelsByName: ReadonlyMap<string, string>;
  }> {
    const data = await this.#client.execute<unknown>(
      "TeamQuarantineContext",
      TEAM_QUARANTINE_CONTEXT_QUERY,
      { teamKey },
      { signal },
    );
    const teamsConnection = asRecordOrNull(asRecordOrNull(data)?.["teams"]);
    const teams = teamsConnection === null ? null : asArrayOrNull(teamsConnection.nodes);
    if (teams === null) {
      throw new LinearGraphQLError(
        "Linear TeamQuarantineContext returned no `teams` connection.",
        { operation: "TeamQuarantineContext" },
      );
    }
    const team = teams
      .map((entry) => asRecordOrNull(entry))
      .find((entry): entry is Record<string, unknown> => entry !== null);
    if (team === undefined) {
      throw new LinearGraphQLError(
        `Linear team \`${teamKey}\` was not found; cannot resolve its Backlog state.`,
        { operation: "TeamQuarantineContext" },
      );
    }
    const teamId = asString(team.id);
    if (teamId === null || teamId.length === 0) {
      throw new LinearGraphQLError(
        `Linear team \`${teamKey}\` has no usable id.`,
        { operation: "TeamQuarantineContext" },
      );
    }
    const statesConnection = connectionNodes(team.states) ?? [];
    let backlogStateId: string | null = null;
    for (const rawState of statesConnection) {
      const state = asRecordOrNull(rawState);
      if (state === null || asString(state.type) !== "backlog") continue;
      backlogStateId = asString(state.id);
      if (backlogStateId !== null) break;
    }
    if (backlogStateId === null) {
      throw new LinearGraphQLError(
        `Linear team \`${teamKey}\` has no \`Backlog\` workflow state; refusing to file a quarantined finding outside its mandatory Backlog quarantine.`,
        { operation: "TeamQuarantineContext" },
      );
    }
    const labelsByName = new Map<string, string>();
    for (const rawLabel of connectionNodes(team.labels) ?? []) {
      const label = asRecordOrNull(rawLabel);
      if (label === null) continue;
      const name = asString(label.name);
      const id = asString(label.id);
      if (name === null || id === null) continue;
      labelsByName.set(name.trim().toLowerCase(), id);
    }
    return { id: teamId, backlogStateId, labelsByName };
  }

  async #resolveQuarantineLabelIds(
    team: { readonly id: string; readonly labelsByName: ReadonlyMap<string, string> },
    labels: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<readonly string[]> {
    const labelIds: string[] = [];
    for (const label of labels) {
      const existing = team.labelsByName.get(label.trim().toLowerCase());
      if (existing !== undefined) {
        labelIds.push(existing);
        continue;
      }
      const data = await this.#client.execute<unknown>(
        "CreateLinearLabel",
        CREATE_LINEAR_LABEL_MUTATION,
        { input: { name: label, teamId: team.id } },
        { signal },
      );
      const payload = asRecordOrNull(asRecordOrNull(data)?.["issueLabelCreate"]);
      const created = payload === null ? null : asRecordOrNull(payload["issueLabel"]);
      const createdId = created === null ? null : asString(created["id"]);
      if (payload === null || payload["success"] === false || createdId === null) {
        throw new LinearGraphQLError(
          `Unable to create missing quarantine label \`${label}\`; refusing to file a finding without its mandated labels.`,
          { operation: "CreateLinearLabel" },
        );
      }
      labelIds.push(createdId);
    }
    return labelIds;
  }

  async #resolveQuarantineProjectId(
    projectRef: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string | null> {
    if (projectRef === undefined || projectRef === null) {
      return null;
    }
    const parsed = parseLinearWorkRef(projectRef);
    if (parsed === null || parsed.entityKind !== "project") {
      throw new LinearGraphQLError(
        `Quarantined finding projectRef (${JSON.stringify(projectRef)}) is not a \`linear://P-<TEAM>-<n>\` project URI.`,
        { operation: "fileQuarantinedFinding" },
      );
    }
    const nodes = await this.#paginate(
      "ResolveQuarantineProject",
      RESOLVE_PROJECT_BY_REF_QUERY,
      (cursor) => ({
        // `ProjectFilter` cannot filter on `identifier`; scope by lead team and match the
        // canonical `P-<TEAM>-<n>` identifier client-side.
        filter: { or: [{ leadTeam: { key: { eq: parsed.teamKey ?? "" } } }] },
        first: this.#client.pageSize,
        after: cursor,
      }),
      signal,
      "projects",
    );
    const project = nodes
      .map((entry) => asRecordOrNull(entry))
      .find(
        (entry): entry is Record<string, unknown> =>
          entry !== null &&
          (asString(entry.identifier) ?? "").toUpperCase() === parsed.externalId.toUpperCase(),
      );
    if (project === undefined) {
      throw new LinearGraphQLError(
        `Quarantined finding projectRef \`${parsed.externalId}\` did not resolve to a Linear project.`,
        { operation: "ResolveQuarantineProject" },
      );
    }
    const projectId = asString(project.id);
    if (projectId === null || projectId.length === 0) {
      throw new LinearGraphQLError(
        `Linear project \`${parsed.externalId}\` has no usable id.`,
        { operation: "ResolveQuarantineProject" },
      );
    }
    return projectId;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Raw-node mappers                                                                              */
/* -------------------------------------------------------------------------------------------- */

function readWorkRefBase(
  identifier: string | null,
): { readonly uri: string; readonly externalId: string; readonly teamKey: string | undefined; readonly number: number | undefined; readonly entityKind: "issue" | "project" } | null {
  if (identifier === null || identifier.length === 0) {
    return null;
  }
  const parsed = parseLinearWorkRef(`linear://${identifier}`);
  if (parsed === null) {
    return null;
  }
  return {
    uri: parsed.uri,
    externalId: parsed.externalId,
    teamKey: parsed.teamKey,
    number: parsed.number,
    entityKind: parsed.entityKind === "project" ? "project" : "issue",
  };
}

function mapIssueToResolvedWorkRef(node: unknown): ResolvedExecutionWorkRef | null {
  const record = asRecordOrNull(node);
  if (record === null) return null;
  const base = readWorkRefBase(asString(record.identifier));
  if (base === null || base.entityKind !== "issue") return null;
  const state = readState(record);
  const labels = readLabelNames(record);
  const modelTier = readModelTier(labels);
  return {
    uri: base.uri,
    scheme: "linear",
    externalId: base.externalId,
    entityKind: "issue",
    ...(base.teamKey === undefined ? {} : { teamKey: base.teamKey }),
    ...(base.number === undefined ? {} : { number: base.number }),
    title: asString(record.title) ?? "",
    state: state?.name ?? "Unknown",
    stateType: normalizeIssueStateType(state?.type),
    labels,
    ...(modelTier === null ? {} : { modelTier }),
    updatedAt: asString(record.updatedAt) ?? "",
    completedAt: asString(record.completedAt),
    projectRef: readProjectRef(record),
    blockedByRefs: readBlockedByRefs(record),
    ...(asString(record.url) === null ? {} : { url: asString(record.url) as string }),
  };
}

function mapProjectToResolvedWorkRef(node: unknown): ResolvedExecutionWorkRef | null {
  const record = asRecordOrNull(node);
  if (record === null) return null;
  const base = readWorkRefBase(asString(record.identifier));
  if (base === null || base.entityKind !== "project") return null;
  const state = readState(record);
  const labels = readLabelNames(record);
  const modelTier = readModelTier(labels);
  return {
    uri: base.uri,
    scheme: "linear",
    externalId: base.externalId,
    entityKind: "project",
    ...(base.teamKey === undefined ? {} : { teamKey: base.teamKey }),
    ...(base.number === undefined ? {} : { number: base.number }),
    title: asString(record.title) ?? asString(record.name) ?? "",
    state: state?.name ?? "Unknown",
    stateType: normalizeProjectStateType(state?.type),
    labels,
    ...(modelTier === null ? {} : { modelTier }),
    updatedAt: asString(record.updatedAt) ?? "",
    completedAt: asString(record.completedAt),
    projectRef: null,
    blockedByRefs: [],
    ...(asString(record.url) === null ? {} : { url: asString(record.url) as string }),
  };
}

function compareReceipts(left: CompletedWorkReceipt, right: CompletedWorkReceipt): number {
  const delta = Date.parse(left.completedAt) - Date.parse(right.completedAt);
  if (Number.isFinite(delta) && delta !== 0) {
    return delta;
  }
  return left.workRef.uri.localeCompare(right.workRef.uri);
}

function buildReceiptCorpus(
  summaryMarkdown: string,
  closingReceiptMarkdown: string | null,
): string {
  return closingReceiptMarkdown === null
    ? summaryMarkdown
    : `${summaryMarkdown}\n\n${closingReceiptMarkdown}`;
}

function mapIssueToCompletedReceipt(
  node: unknown,
  signal: AbortSignal | undefined,
): CompletedWorkReceipt | null {
  throwIfAborted(signal);
  const record = asRecordOrNull(node);
  if (record === null) return null;
  const base = readWorkRefBase(asString(record.identifier));
  if (base === null || base.entityKind !== "issue") return null;
  const completedAt = asString(record.completedAt);
  if (completedAt === null) return null;
  const updatedAt = asString(record.updatedAt) ?? completedAt;
  const summaryMarkdown = asString(record.description) ?? "";
  const closing = selectClosingReceiptComment(readCommentNodes(record));
  const corpus = buildReceiptCorpus(summaryMarkdown, closing?.body ?? null);
  const labels = readLabelNames(record);
  return {
    workRef: {
      uri: base.uri,
      scheme: "linear",
      externalId: base.externalId,
      entityKind: "issue",
      ...(base.teamKey === undefined ? {} : { teamKey: base.teamKey }),
      ...(base.number === undefined ? {} : { number: base.number }),
    },
    entityKind: "issue",
    title: asString(record.title) ?? "",
    summaryMarkdown,
    closingReceiptMarkdown: closing?.body ?? null,
    referencedCommitShas: extractCommitShas(corpus),
    referencedBranches: extractBranchNames(corpus),
    labels,
    modelTier: readModelTier(labels),
    projectRef: readProjectRef(record),
    completedAt,
    updatedAt,
    ...(asString(record.url) === null ? {} : { url: asString(record.url) as string }),
  };
}

function mapProjectToCompletedReceipt(node: unknown): CompletedWorkReceipt | null {
  const record = asRecordOrNull(node);
  if (record === null) return null;
  const base = readWorkRefBase(asString(record.identifier));
  if (base === null || base.entityKind !== "project") return null;
  const completedAt = asString(record.completedAt);
  if (completedAt === null) return null;
  const updatedAt = asString(record.updatedAt) ?? completedAt;
  const summaryMarkdown = asString(record.description) ?? asString(record.summary) ?? "";
  const closing = selectClosingReceiptComment(readCommentNodes(record));
  const corpus = buildReceiptCorpus(summaryMarkdown, closing?.body ?? null);
  const labels = readLabelNames(record);
  return {
    workRef: {
      uri: base.uri,
      scheme: "linear",
      externalId: base.externalId,
      entityKind: "project",
      ...(base.teamKey === undefined ? {} : { teamKey: base.teamKey }),
      ...(base.number === undefined ? {} : { number: base.number }),
    },
    entityKind: "project",
    title: asString(record.title) ?? asString(record.name) ?? "",
    summaryMarkdown,
    closingReceiptMarkdown: closing?.body ?? null,
    referencedCommitShas: extractCommitShas(corpus),
    referencedBranches: extractBranchNames(corpus),
    labels,
    modelTier: readModelTier(labels),
    projectRef: null,
    completedAt,
    updatedAt,
    ...(asString(record.url) === null ? {} : { url: asString(record.url) as string }),
  };
}

function mapCommentToEscalationReceipt(node: unknown): EscalationThreadReceipt | null {
  const record = asRecordOrNull(node);
  if (record === null) return null;
  const body = asString(record.body);
  const commentId = asString(record.id);
  const createdAt = asString(record.createdAt);
  if (body === null || commentId === null || createdAt === null) return null;
  if (!isEscalationComment(body)) return null;
  const issue = asRecordOrNull(record.issue);
  if (issue === null) return null;
  const base = readWorkRefBase(asString(issue.identifier));
  if (base === null || base.entityKind !== "issue") return null;
  const state = readState(issue);
  const user = asRecordOrNull(record.user);
  const botActor = asRecordOrNull(record.botActor);
  const legacyAuthor = asRecordOrNull(record.author);
  const authorName =
    (user === null ? null : asString(user.name)) ??
    (botActor === null ? null : asString(botActor.name)) ??
    (legacyAuthor === null ? null : asString(legacyAuthor.name));
  const issueUrl = asString(issue.url);
  const commentUrl = asString(record.url);
  const url = commentUrl ?? (issueUrl === null ? undefined : `${issueUrl}#${commentId}`);
  return {
    workRef: {
      uri: base.uri,
      scheme: "linear",
      externalId: base.externalId,
      entityKind: "issue",
      ...(base.teamKey === undefined ? {} : { teamKey: base.teamKey }),
      ...(base.number === undefined ? {} : { number: base.number }),
    },
    issueTitle: asString(issue.title) ?? "",
    commentId,
    author: authorName,
    escalationMarkdown: body,
    createdAt,
    updatedAt: asString(record.updatedAt) ?? createdAt,
    resolved: state?.type === "completed",
    ...(url === undefined ? {} : { url }),
  };
}

/**
 * Creates the V1 `linear://` execution adapter.
 *
 * Pass `{ transport }` for offline/unit use; omit it to lazily construct the live `fetch`
 * transport (which resolves `LINEAR_API_KEY` only when a request is dispatched).
 */
export function createLinearExecutionAdapter(
  options?: LinearExecutionAdapterOptions,
): FullExecutionAdapterContract {
  return new LinearExecutionAdapter(options);
}
