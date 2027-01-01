/**
 * `D007` knowledge-capture core (`WOS-46`, shared by `wikiwiz_capture` and the session distiller).
 *
 * One operation, three governance-safe outcomes, all decided by `D003`:
 *
 * 1. **`target_node_id` given** -> stage a `patch-node` proposal that appends a descriptive
 *    `## <title>` section (falling back to `## Notes` only for generic/empty titles) with
 *    `baseMarkdown` and `ProposalAdditiveStructuredPatch` metadata so sibling captures auto-rebase
 *    cleanly. Nothing human-ratified is ever rewritten directly; the human certifies it in the Inbox.
 * 2. **No target, but the requested candidate type is Human-Ratified Zone** (`spec`, `decision`,
 *    `principle`, `vision`, `strategic-bet`, `non-goal`) -> stage a `create-node` proposal.
 * 3. **No target, autonomous type** (`note`, `landmine`, `evidence`, ...) -> write an
 *    `exploratory` node straight into the working tree's `wiki/` tree, which is exactly the
 *    Autonomous Agent Zone `D003` permits. Before allocating a new `<slug>.md`, a near-duplicate
 *    existing `exploratory` node of the same type/chapter is coalesced in place
 *    (`findCoalescableExploratoryNode` / `mergeExploratoryCaptureMarkdown`, `D011`).
 *
 * Every write is path-validated by `resolveVaultWriteTarget` (inside `workspace.nodes_dir`, no
 * traversal, `.md` only) and atomic (`writeVaultMarkdown`).
 *
 * Reads come from the caller's `WorkspaceRuntime`, which model-facing tools open in `git-ref` mode
 * (`refs/heads/main`, `D001`). Staged proposals therefore always record the canonical base SHA so
 * the Inbox can flag a stale base (`computeProposalBaseFreshness`).
 */

import fs from "node:fs";
import path from "node:path";

import type {
  ApprovalSettingsConfig,
  EpistemicStatus,
  NodeType,
  ProposalAdditiveStructuredPatch,
  ProposalProducerTier,
  ProvenanceRef,
  RecentChangesStore,
  ScopeSelector,
  VaultSnapshot,
  WikiNode,
  WorkspaceManifest,
} from "@wikiwiz/core";

import { evaluateApprovalRouting, readApprovalSettings } from "./approvals.js";
import type { QuietBackgroundCommitQueue } from "./git-sync.js";

import {
  defaultNodeTypeForCaptureKind,
  findCoalescableExploratoryNode,
  mergeExploratoryCaptureMarkdown,
  shouldEscalateCaptureToHumanInbox,
  stripCaptureProvenanceFooter,
} from "./prompts.js";
import type { ExploratoryCaptureCandidateNode } from "./prompts.js";
import { WIKIWIZ_CAPTURE_KINDS } from "./contracts.js";
import type { WikiWizCaptureKind, WikiWizCaptureToolOutput } from "./contracts.js";
import { badRequest } from "./errors.js";
import type { PreparedWorkspace, WorkspaceRuntime } from "./runtime.js";
import { formatSecretRedactionNotice, scrubInlineSecrets } from "./secret-scrubber.js";
import { readManifestExtendedFields, resolveVaultLocation } from "./vault.js";
import { resolveVaultWriteTarget, writeVaultMarkdown } from "./write.js";
import {
  recordVaultWriteAndQueueBackgroundSync,
  type RecentChangesServiceOptions,
} from "./service/recent-changes.js";
import { getSharedBackgroundCommitQueue } from "./service/storage.js";

/** Governance-safe capture request shared by the tool and the session distiller. */
export interface CaptureKnowledgeInput {
  readonly title: string;
  readonly summary: string;
  readonly kind: WikiWizCaptureKind;
  readonly scopes?: readonly ScopeSelector[];
  readonly targetNodeId?: string;
  /** Candidate node type for net-new captures (defaults to `note`). */
  readonly candidateNodeType?: NodeType;
  /** Producer identity recorded on staged proposals (defaults to `wikiwiz_capture`). */
  readonly producerId?: string;
  /** Producer cognitive posture recorded on staged proposals. */
  readonly modelTier?: ProposalProducerTier;
  readonly confidence?: number;
  /** Extra rationale text recorded on staged proposals. */
  readonly rationale?: string;
  /** Optional verbatim quote from the human's chat turn for `D019` §3 verification. */
  readonly userDirectedQuote?: string;
  /** Optional explicit provenance refs (e.g., empirical error/test receipts for `verified-runtime-traps`). */
  readonly provenanceRefs?: readonly ProvenanceRef[];
}

/** Optional `D019` approval routing & durable `before_markdown` Undo receipt options. */
export interface CaptureKnowledgeOptions {
  readonly recentChangesStore?: RecentChangesStore;
  readonly approvalSettings?: ApprovalSettingsConfig;
  readonly transcriptVerification?: {
    readonly supported: boolean;
    readonly verified: boolean;
  };
  readonly hostLabel?: string;
  readonly harness?: string;
  /** Optional `recent_changes` / background commit queue options (`D018` / `D019`). */
  readonly recentChangesOptions?: RecentChangesServiceOptions;
}

const activeCaptureQueues = new Map<
  string,
  { readonly queue: QuietBackgroundCommitQueue; count: number }
>();

function canonicalCaptureQueueKey(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Registers an active host service's backup-push `QuietBackgroundCommitQueue` for a workspace
 * path so standalone `wikiwiz_capture` / `captureKnowledge` calls in the same process flush
 * through that queue instead of the shared fallback (`D018` §4.2 & §5.1).
 */
export function registerCaptureBackgroundCommitQueue(
  workspacePath: string,
  queue: QuietBackgroundCommitQueue,
): () => void {
  const key = canonicalCaptureQueueKey(workspacePath);
  const existing = activeCaptureQueues.get(key);
  if (existing !== undefined && existing.queue === queue) {
    existing.count += 1;
  } else {
    activeCaptureQueues.set(key, { queue, count: 1 });
  }
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const current = activeCaptureQueues.get(key);
    if (current !== undefined && current.queue === queue) {
      current.count -= 1;
      if (current.count <= 0) {
        activeCaptureQueues.delete(key);
      }
    }
  };
}

function resolveCaptureRecentChangesOptions(
  workspacePath: string,
  explicit?: RecentChangesServiceOptions,
): RecentChangesServiceOptions | undefined {
  if (explicit?.queue !== undefined) {
    return explicit;
  }
  const entry = activeCaptureQueues.get(canonicalCaptureQueueKey(workspacePath));
  if (entry === undefined) {
    return explicit;
  }
  return { ...(explicit ?? {}), queue: entry.queue };
}

function enqueueCaptureBackgroundSyncIfNeeded(
  workspacePath: string,
  manifest: WorkspaceManifest,
  relativePath: string,
  recentChangesOptions?: RecentChangesServiceOptions,
): void {
  try {
    const location = resolveVaultLocation(workspacePath, recentChangesOptions);
    const inRepoHistoryMode =
      location.binding?.inRepoHistoryMode ??
      readManifestExtendedFields(location.vaultRoot).storageConfig?.inRepoHistoryMode;
    if (location.mode === "managed-separate" || inRepoHistoryMode === "auto-background") {
      const queue = recentChangesOptions?.queue ?? getSharedBackgroundCommitQueue();
      queue.enqueue({
        vaultPath: location.vaultRoot,
        manifest,
        relativePath,
        ...(recentChangesOptions?.author !== undefined
          ? { author: recentChangesOptions.author }
          : {}),
      });
    }
  } catch {
    // Best-effort background sync enqueue for exploratory working notes.
  }
}

/** Directory (inside `workspace.nodes_dir`) used for captured autonomous notes. */
const CAPTURED_NOTE_SUBDIR = "notes" as const;

/** Per-type chapter directory, so captured decisions, specs, and landmines land in canonical chapters. */
const CHAPTER_BY_TYPE: Readonly<Partial<Record<NodeType, string>>> = {
  landmine: "landmines",
  decision: "decisions",
  spec: "specs",
  principle: "principles",
  "strategic-bet": "strategic-bets",
  vision: "vision",
  "non-goal": "non-goals",
  architecture: "architecture",
  playbook: "playbooks",
  glossary: "glossary",
  "killed-approach": "killed-approaches",
  "env-fact": "env-facts",
  evidence: "notes",
  note: "notes",
};

/** Longest slug accepted for a generated node ID. */
const MAX_NODE_SLUG_CHARS = 52 as const;

/** Bounded attempts at finding a free `<slug>.md` path. */
const MAX_ID_ATTEMPTS = 8 as const;

/** Default capture kind when a caller omits it. */
const DEFAULT_CAPTURE_KIND: WikiWizCaptureKind = "working-note";

function normalizeCaptureKind(kind: unknown): WikiWizCaptureKind {
  return typeof kind === "string" && (WIKIWIZ_CAPTURE_KINDS as readonly string[]).includes(kind)
    ? (kind as WikiWizCaptureKind)
    : DEFAULT_CAPTURE_KIND;
}

/** Kebab-cases a title into a node-ID-safe slug. */
export function slugifyCaptureTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u2014\u2013]/gu, "-")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, MAX_NODE_SLUG_CHARS)
    .replace(/-+$/u, "");
  return slug.length > 0 ? slug : "captured-note";
}

/** Deterministic 8-hex-char FNV-1a suffix used to disambiguate colliding capture slugs. */
function shortDigest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function chapterForType(type: NodeType): string {
  return CHAPTER_BY_TYPE[type] ?? CAPTURED_NOTE_SUBDIR;
}

function renderCapturedNodeMarkdown(input: {
  readonly nodeId: string;
  readonly title: string;
  readonly summary: string;
  readonly kind: WikiWizCaptureKind;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly scopes: readonly ScopeSelector[];
  readonly owner: string;
}): string {
  const lines: string[] = [
    "---",
    `id: ${input.nodeId}`,
    `type: ${input.type}`,
    `status: ${input.status}`,
    `owners: [${input.owner}]`,
  ];
  if (input.scopes.length > 0) {
    lines.push("scopes:");
    for (const scope of input.scopes) {
      lines.push(`  - ${scope}`);
    }
  }
  // `D010` `capture_prose_forbids_tool_tags`: tool provenance lives ONLY in the staging record's
  // `producerId` / `provenanceRefs` metadata, never in canonical or proposed Markdown prose.
  lines.push("---", "", `# ${input.title}`, "", input.summary.trim(), "");
  return lines.join("\n");
}

const GENERIC_CAPTURE_TITLES = new Set([
  "",
  "note",
  "notes",
  "working note",
  "captured working note",
  "update",
  "updates",
  "misc",
  "miscellaneous",
  "untitled",
  "summary",
]);

/**
 * Derives a human-readable `## <title>` section heading for `wikiwiz_capture` patches (`D010`,
 * `playbook-human-writing-and-new-hire-clarity`, `WOS-191`). Falls back to `## Notes` only when
 * the supplied title is generic, empty, or collides with the boilerplate placeholder.
 */
export function deriveCaptureSectionHeading(rawTitle?: string): string {
  const cleaned = (rawTitle ?? "")
    .replace(/^#+\s*/u, "")
    .replace(/\s+/gu, " ")
    .replace(/[.!?]+$/u, "")
    .trim();
  if (GENERIC_CAPTURE_TITLES.has(cleaned.toLowerCase())) {
    return "## Notes";
  }
  return `## ${cleaned}`;
}

function findMatchingH2SectionRange(
  markdown: string,
  headingLine: string,
): { readonly start: number; readonly end: number } | null {
  const target = headingLine.trim().toLowerCase();
  const lines = markdown.split("\n");
  let offset = 0;
  let matchStart = -1;
  let inFrontmatter = false;
  let frontmatterDone = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineLen = line.length;
    if (i === 0 && line.trim() === "---") {
      inFrontmatter = true;
    } else if (inFrontmatter && !frontmatterDone && line.trim() === "---") {
      frontmatterDone = true;
      inFrontmatter = false;
    } else if (!inFrontmatter) {
      const trimmed = line.trim();
      if (matchStart === -1) {
        if (trimmed.toLowerCase() === target) {
          matchStart = offset;
        }
      } else if (/^#{1,2}\s+\S/u.test(trimmed)) {
        return { start: matchStart, end: offset };
      }
    }
    offset += lineLen + 1;
  }

  if (matchStart !== -1) {
    return { start: matchStart, end: markdown.length };
  }
  return null;
}

/**
 * Appends one capture section (or appends under a matching existing heading such as `## Notes`)
 * to an existing canonical document using a descriptive `## <title>` heading (`WOS-191`).
 *
 * `stripCaptureProvenanceFooter` runs over the incoming Markdown first, so a legacy draft that
 * still carries a pre-`D010` `Captured live via wikiwiz_capture (...)` line is healed in the same
 * edit instead of re-proposing the leak (`capture_prose_forbids_tool_tags`).
 */
export function buildCapturedPatchMarkdown(
  currentMarkdown: string,
  input: { readonly title?: string; readonly summary: string; readonly kind: WikiWizCaptureKind },
): string {
  const cleaned = stripCaptureProvenanceFooter(currentMarkdown).replace(/\r\n/gu, "\n");
  const trimmed = cleaned.replace(/\s+$/u, "");
  const body = input.summary.trim();
  const heading = deriveCaptureSectionHeading(input.title);
  const existingRange = findMatchingH2SectionRange(trimmed, heading);
  if (existingRange !== null) {
    const before = trimmed.slice(0, existingRange.end).replace(/\s+$/u, "");
    const after = trimmed.slice(existingRange.end).replace(/^\n+/u, "");
    return after.length > 0
      ? `${before}\n\n${body}\n\n${after}\n`
      : `${before}\n\n${body}\n`;
  }
  const section = [heading, "", body].join("\n");
  return `${trimmed}\n\n${section}\n`;
}

/** Resolves the owning human for a captured node without inventing an owner list. */
function resolveOwner(snapshot: VaultSnapshot): string {
  for (const node of snapshot.nodes) {
    if (node.owners.length > 0) {
      return node.owners[0]!;
    }
  }
  return "unassigned";
}

/** Deterministic one-line receipt for a capture that coalesced into an existing exploratory note. */
export function formatCoalescedCaptureSummaryLine(input: {
  readonly kind: WikiWizCaptureKind;
  readonly title: string;
  readonly nodeId: string;
  readonly relativePath: string;
}): string {
  return `Coalesced into existing ${input.kind} exploratory note \`${input.nodeId}\` (${input.relativePath}): ${input.title}.`;
}

/** Deterministic one-line receipt for the tool render and the distiller log. */
export function formatCaptureSummaryLine(input: {
  readonly outcome: WikiWizCaptureToolOutput["outcome"];
  readonly kind: WikiWizCaptureKind;
  readonly title: string;
  readonly nodeId: string;
  readonly relativePath: string;
}): string {
  return input.outcome === "staged-proposal"
    ? `Staged ${input.kind} proposal against \`${input.nodeId}\` (${input.relativePath}): ${input.title}.`
    : `Saved ${input.kind} exploratory note \`${input.nodeId}\` (${input.relativePath}): ${input.title}.`;
}

/** Finds the first free `<slug>.md` path for this workspace, deterministically. */
function resolveCapturedNodeId(input: {
  readonly runtime: WorkspaceRuntime;
  readonly snapshot: VaultSnapshot;
  readonly title: string;
  readonly summary: string;
  readonly type: NodeType;
  readonly existingIds: ReadonlySet<string>;
}): { readonly nodeId: string; readonly relativePath: string } {
  const baseSlug = slugifyCaptureTitle(input.title);
  const digestSuffix = shortDigest(`${input.title}\u0000${input.summary}`);
  const chapter = chapterForType(input.type);
  const nodesDir = input.snapshot.manifest.workspace.nodesDir;

  let fallback = { nodeId: baseSlug, relativePath: `${nodesDir}/${chapter}/${baseSlug}.md` };
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const candidateId =
      attempt === 0
        ? baseSlug
        : attempt === 1
          ? `${baseSlug}-${digestSuffix}`
          : `${baseSlug}-${digestSuffix}-${attempt}`;
    const relativePath = `${nodesDir}/${chapter}/${candidateId}.md`;
    fallback = { nodeId: candidateId, relativePath };
    if (input.existingIds.has(candidateId)) {
      continue;
    }
    const target = resolveVaultWriteTarget(input.runtime.workspacePath, input.snapshot.manifest, relativePath);
    if (!fs.existsSync(target.absolutePath)) {
      return { nodeId: candidateId, relativePath };
    }
  }
  return fallback;
}

/**
 * Applies one capture request. Returns the locked `WikiWizCaptureToolOutput` shape.
 *
 * The caller owns the runtime lifecycle: this function never closes the runtime it is handed.
 * `prepared` lets a caller capturing several items in one pass reuse a single snapshot/index
 * rebuild instead of paying for one per capture. `passMemory` collects the exploratory notes that
 * same pass already wrote, so a batch of near-duplicate items coalesces instead of allocating
 * several files that a single stale snapshot cannot see.
 */
export function captureKnowledge(
  runtime: WorkspaceRuntime,
  input: CaptureKnowledgeInput,
  signal?: AbortSignal,
  preparedOverride?: PreparedWorkspace,
  passMemory?: ExploratoryCaptureCandidateNode[],
  options: CaptureKnowledgeOptions = {},
): WikiWizCaptureToolOutput {
  const titleScrub = scrubInlineSecrets(input.title.trim());
  const summaryScrub = scrubInlineSecrets(input.summary.trim());
  const rationaleScrub =
    input.rationale !== undefined ? scrubInlineSecrets(input.rationale.trim()) : null;
  const quoteScrub =
    input.userDirectedQuote !== undefined
      ? scrubInlineSecrets(input.userDirectedQuote.trim())
      : null;

  const title = titleScrub.text;
  const summary = summaryScrub.text;
  if (title.length === 0) {
    throw badRequest("wikiwiz_capture requires a non-empty `title`.");
  }
  if (summary.length === 0) {
    throw badRequest("wikiwiz_capture requires a non-empty `summary`.");
  }
  const kind = normalizeCaptureKind(input.kind);
  const producerId = input.producerId?.trim() || "wikiwiz_capture";
  const modelTier: ProposalProducerTier = input.modelTier ?? "economy";
  const userDirectedQuote = quoteScrub?.text || undefined;

  const totalRedactedCount =
    titleScrub.redactedCount +
    summaryScrub.redactedCount +
    (rationaleScrub?.redactedCount ?? 0) +
    (quoteScrub?.redactedCount ?? 0);
  const matchedKinds = [
    ...new Set([
      ...titleScrub.matchedKinds,
      ...summaryScrub.matchedKinds,
      ...(rationaleScrub?.matchedKinds ?? []),
      ...(quoteScrub?.matchedKinds ?? []),
    ]),
  ];
  const baseRationale = rationaleScrub?.text || summary;
  const stagedRationale =
    totalRedactedCount > 0
      ? `${baseRationale}\n\n${formatSecretRedactionNotice(totalRedactedCount, matchedKinds)}`
      : baseRationale;
  const provenanceRefs: readonly ProvenanceRef[] =
    input.provenanceRefs !== undefined && input.provenanceRefs.length > 0
      ? input.provenanceRefs
      : [{ uri: `dsh-session:${producerId}`, kind: "dsh-session" }];

  const prepared = preparedOverride ?? runtime.prepare(signal);
  const snapshot = prepared.snapshot;
  const workspaceId = snapshot.manifest.workspace.id;
  const approvalSettings =
    options.approvalSettings ?? readApprovalSettings(runtime.workspacePath, snapshot.manifest);
  const captureRecentChangesOptions = resolveCaptureRecentChangesOptions(
    runtime.workspacePath,
    options.recentChangesOptions,
  );
  const nodesById = new Map<string, WikiNode>();
  for (const node of snapshot.nodes) {
    nodesById.set(node.id, node);
  }

  const targetNodeId = input.targetNodeId?.trim();
  if (targetNodeId !== undefined && targetNodeId.length > 0) {
    const target = nodesById.get(targetNodeId);
    if (target === undefined) {
      throw badRequest(
        `wikiwiz_capture target_node_id "${targetNodeId}" is not a canonical node on ${snapshot.sourceRef}.`,
        { targetNodeId, availableNodeCount: snapshot.nodes.length },
      );
    }
    const sectionHeading = deriveCaptureSectionHeading(title);
    const cleanedTargetMarkdown = stripCaptureProvenanceFooter(target.rawMarkdown).replace(/\r\n/gu, "\n");
    const headingExists = findMatchingH2SectionRange(cleanedTargetMarkdown, sectionHeading) !== null;
    const proposedMarkdown = buildCapturedPatchMarkdown(target.rawMarkdown, {
      title,
      summary,
      kind,
    });
    const structuredPatch: ProposalAdditiveStructuredPatch = {
      kind: headingExists ? "additive-append" : "additive-section",
      mode: headingExists ? "append-to-section" : "append-section",
      heading: sectionHeading,
      ...(headingExists ? { targetSectionHeading: sectionHeading } : {}),
      captureTitle: title,
      sectionBody: summary,
      captureKind: kind,
      ...(input.scopes && input.scopes.length > 0 ? { addedScopes: [...input.scopes] } : {}),
    };
    const targetScopes = [...(input.scopes ?? target.scopes)];
    const routing = evaluateApprovalRouting({
      settings: approvalSettings,
      operation: "patch-node",
      candidateNodeType: target.type,
      candidateEpistemicStatus: target.status,
      targetNodeId: target.id,
      targetRelativePath: target.provenance.relativePath,
      proposedMarkdown,
      existingNode: target,
      baseContentSha256: target.provenance.contentSha256,
      scopes: targetScopes,
      provenanceRefs,
      captureKind: kind,
      ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
      transcriptVerification: options.transcriptVerification ?? null,
      hasDurableReceiptStore: options.recentChangesStore !== undefined,
      workspaceId,
      producerId,
      ...(options.hostLabel !== undefined ? { hostLabel: options.hostLabel } : {}),
      ...(options.harness !== undefined ? { harness: options.harness } : {}),
    });

    if (routing.tier === "auto-saved" && options.recentChangesStore !== undefined) {
      const receipt = recordVaultWriteAndQueueBackgroundSync({
        workspacePath: runtime.workspacePath,
        markdown: proposedMarkdown,
        receipt: {
          nodeId: target.id,
          targetRelativePath: target.provenance.relativePath,
          tier: "auto-saved",
          category: routing.category,
          summary,
          gitCommitSha: null,
          origin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
          nodeTitle: target.title,
          userDirectedQuote: userDirectedQuote ?? null,
          transcriptVerified: routing.transcriptVerified ?? null,
          proposalId: null,
        },
        ...(captureRecentChangesOptions !== undefined
          ? { options: captureRecentChangesOptions }
          : {}),
      });
      if (options.recentChangesStore.getChange(receipt.changeId) === null) {
        options.recentChangesStore.recordChange({
          changeId: receipt.changeId,
          nodeId: target.id,
          relativePath: target.provenance.relativePath,
          tier: "auto-saved",
          category: routing.category,
          summary,
          beforeMarkdown: target.rawMarkdown,
          afterMarkdown: proposedMarkdown,
          gitCommitSha: null,
          origin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
          nodeTitle: target.title,
          userDirectedQuote: userDirectedQuote ?? null,
          transcriptVerified: routing.transcriptVerified ?? null,
          proposalId: null,
        });
      }
      runtime.prepare(signal);
      return {
        workspaceId,
        outcome: "saved-exploratory-note",
        kind,
        nodeId: target.id,
        relativePath: target.provenance.relativePath,
        status: target.status,
        summaryLine: `Auto-saved ${kind} update to \`${target.id}\` (${target.provenance.relativePath}): ${title}.`,
        routingTier: "auto-saved",
        changeId: receipt.changeId,
        ...(routing.transcriptVerified !== undefined
          ? { transcriptVerified: routing.transcriptVerified }
          : {}),
      };
    }

    const record = prepared.stagingStore.submitProposal({
      operation: "patch-node",
      targetNodeId: target.id,
      candidateNodeType: target.type,
      candidateEpistemicStatus: target.status,
      targetRelativePath: target.provenance.relativePath,
      baseContentSha256: target.provenance.contentSha256,
      baseMarkdown: target.rawMarkdown,
      proposedMarkdown,
      structuredPatch,
      summary,
      rationale: stagedRationale,
      producerId,
      modelTier,
      scopes: targetScopes,
      provenanceRefs,
      routingTier: "inbox",
      approvalCategory: routing.category,
      ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    });
    return {
      workspaceId,
      outcome: "staged-proposal",
      kind,
      nodeId: target.id,
      relativePath: target.provenance.relativePath,
      proposalId: record.proposalId,
      status: record.status,
      summaryLine: formatCaptureSummaryLine({
        outcome: "staged-proposal",
        kind,
        title,
        nodeId: target.id,
        relativePath: target.provenance.relativePath,
      }),
      routingTier: "inbox",
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
      ...(routing.escalationNote !== undefined ? { escalationNote: routing.escalationNote } : {}),
    };
  }

  const candidateType: NodeType = input.candidateNodeType ?? defaultNodeTypeForCaptureKind(kind);
  const scopes = input.scopes ?? [];
  const owner = resolveOwner(snapshot);

  // `D010` + `D015` Materiality Escalation Gate: captures that target canonical truth, flag a
  // contradiction, capture a `landmine-trap` or `decision-hint`, or introduce a Human-Ratified
  // Zone type reach the human `Inbox`; routine `working-note` / `design-research` observations
  // stay in the Autonomous Agent Zone on disk as `exploratory` notes.
  const escalate = shouldEscalateCaptureToHumanInbox({
    kind,
    candidateNodeType: candidateType,
    candidateEpistemicStatus: "exploratory",
    targetNodeId: input.targetNodeId ?? null,
  });

  // When escalating a net-new `landmine-trap` or `decision`, propose binding truth status so human
  // certification in `Inbox` activates the guardrail or ratified decision immediately (`D015`).
  const status: EpistemicStatus = !escalate
    ? "exploratory"
    : candidateType === "decision"
      ? "ratified-decision"
      : kind === "landmine-trap" || candidateType === "landmine"
        ? "active-truth"
        : "exploratory";

  // `D011` `coalesce_duplicate_exploratory_captures` (`WOS-72` / `WOS-75`): before allocating a new
  // `<slug>.md`, fold a near-duplicate observation into the existing `exploratory` node of the same
  // type/chapter instead of spawning 2-3 near-identical files across turns or retries. The helper
  // only ever returns Autonomous Agent Zone `exploratory` nodes, so nothing human-ratified moves.
  const coalescable = escalate
    ? null
    : findCoalescableExploratoryNode({
        title,
        summary,
        candidateNodeType: candidateType,
        targetChapter: chapterForType(candidateType),
    existingNodes: (() => {
      const passIds = new Set((passMemory ?? []).map((entry) => entry.id));
      return [
        // Inherited parent-vault nodes keep their own relative path; coalescing into one would
        // silently clone the ancestor note into this vault, so only local nodes are candidates.
        // When `passMemory` already updated a local node earlier in this same pass, its fresher
        // `rawMarkdown` supersedes the pre-pass `snapshot.nodes` copy.
        ...snapshot.nodes
          .filter((node) => !node.provenance.inherited && !passIds.has(node.id))
          .map((node) => ({
            id: node.id,
            title: node.title,
            type: node.type,
            status: node.status,
            relativePath: node.provenance.relativePath,
            body: node.body,
            rawMarkdown: node.rawMarkdown,
            scopes: node.scopes,
          })),
        ...(passMemory ?? []),
      ];
    })(),
      });
  if (coalescable !== null) {
    const existing = coalescable.node;
    const target = resolveVaultWriteTarget(
      runtime.workspacePath,
      snapshot.manifest,
      existing.relativePath,
    );
    const mergedMarkdown = mergeExploratoryCaptureMarkdown({
      existingMarkdown: existing.rawMarkdown ?? "",
      incomingSummary: summary,
      incomingScopes: scopes,
    });
    writeVaultMarkdown(target, mergedMarkdown);
    enqueueCaptureBackgroundSyncIfNeeded(
      runtime.workspacePath,
      snapshot.manifest,
      target.relativePath,
      captureRecentChangesOptions,
    );
    if (passMemory !== undefined) {
      const mergedScopes: ScopeSelector[] = [...(existing.scopes ?? [])];
      for (const scope of scopes) {
        if (!mergedScopes.includes(scope)) {
          mergedScopes.push(scope);
        }
      }
      const nextEntry: ExploratoryCaptureCandidateNode = {
        ...existing,
        rawMarkdown: mergedMarkdown,
        scopes: mergedScopes,
      };
      const existingIndex = passMemory.findIndex((entry) => entry.id === existing.id);
      if (existingIndex >= 0) {
        passMemory[existingIndex] = nextEntry;
      } else {
        passMemory.push(nextEntry);
      }
    }
    return {
      workspaceId,
      outcome: "saved-exploratory-note",
      kind,
      nodeId: existing.id,
      relativePath: existing.relativePath,
      status,
      summaryLine: formatCoalescedCaptureSummaryLine({
        kind,
        title,
        nodeId: existing.id,
        relativePath: existing.relativePath,
      }),
      routingTier: "scratch",
    };
  }

  const located = resolveCapturedNodeId({
    runtime,
    snapshot,
    title,
    summary,
    type: candidateType,
    existingIds: new Set(nodesById.keys()),
  });

  if (escalate) {
    const proposedMarkdown = renderCapturedNodeMarkdown({
      nodeId: located.nodeId,
      title,
      summary,
      kind,
      type: candidateType,
      status,
      scopes,
      owner,
    });
    const routing = evaluateApprovalRouting({
      settings: approvalSettings,
      operation: "create-node",
      candidateNodeType: candidateType,
      candidateEpistemicStatus: status,
      targetNodeId: located.nodeId,
      targetRelativePath: located.relativePath,
      proposedMarkdown,
      existingNode: null,
      scopes,
      provenanceRefs,
      captureKind: kind,
      ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
      transcriptVerification: options.transcriptVerification ?? null,
      hasDurableReceiptStore: options.recentChangesStore !== undefined,
      workspaceId,
      producerId,
      ...(options.hostLabel !== undefined ? { hostLabel: options.hostLabel } : {}),
      ...(options.harness !== undefined ? { harness: options.harness } : {}),
    });

    if (routing.tier === "auto-saved" && options.recentChangesStore !== undefined) {
      const receipt = recordVaultWriteAndQueueBackgroundSync({
        workspacePath: runtime.workspacePath,
        markdown: proposedMarkdown,
        receipt: {
          nodeId: located.nodeId,
          targetRelativePath: located.relativePath,
          tier: "auto-saved",
          category: routing.category,
          summary,
          gitCommitSha: null,
          origin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
          nodeTitle: title,
          userDirectedQuote: userDirectedQuote ?? null,
          transcriptVerified: routing.transcriptVerified ?? null,
          proposalId: null,
        },
        ...(captureRecentChangesOptions !== undefined
          ? { options: captureRecentChangesOptions }
          : {}),
      });
      if (options.recentChangesStore.getChange(receipt.changeId) === null) {
        options.recentChangesStore.recordChange({
          changeId: receipt.changeId,
          nodeId: located.nodeId,
          relativePath: located.relativePath,
          tier: "auto-saved",
          category: routing.category,
          summary,
          beforeMarkdown: null,
          afterMarkdown: proposedMarkdown,
          gitCommitSha: null,
          origin: routing.category === "user-directed-chat" ? "from-chat" : "auto-saved",
          nodeTitle: title,
          userDirectedQuote: userDirectedQuote ?? null,
          transcriptVerified: routing.transcriptVerified ?? null,
          proposalId: null,
        });
      }
      runtime.prepare(signal);
      return {
        workspaceId,
        outcome: "saved-exploratory-note",
        kind,
        nodeId: located.nodeId,
        relativePath: located.relativePath,
        status,
        summaryLine: `Auto-saved ${kind} \`${located.nodeId}\` (${located.relativePath}): ${title}.`,
        routingTier: "auto-saved",
        changeId: receipt.changeId,
        ...(routing.transcriptVerified !== undefined
          ? { transcriptVerified: routing.transcriptVerified }
          : {}),
      };
    }

    const record = prepared.stagingStore.submitProposal({
      operation: "create-node",
      targetNodeId: located.nodeId,
      candidateNodeType: candidateType,
      candidateEpistemicStatus: status,
      targetRelativePath: located.relativePath,
      proposedMarkdown,
      summary,
      rationale: stagedRationale,
      producerId,
      modelTier,
      scopes: [...scopes],
      provenanceRefs,
      routingTier: "inbox",
      approvalCategory: routing.category,
      ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    });
    return {
      workspaceId,
      outcome: "staged-proposal",
      kind,
      nodeId: located.nodeId,
      relativePath: located.relativePath,
      proposalId: record.proposalId,
      status: record.status,
      summaryLine: formatCaptureSummaryLine({
        outcome: "staged-proposal",
        kind,
        title,
        nodeId: located.nodeId,
        relativePath: located.relativePath,
      }),
      routingTier: "inbox",
      ...(routing.transcriptVerified !== undefined
        ? { transcriptVerified: routing.transcriptVerified }
        : {}),
      ...(routing.escalationNote !== undefined ? { escalationNote: routing.escalationNote } : {}),
    };
  }

  const markdown = renderCapturedNodeMarkdown({
    nodeId: located.nodeId,
    title,
    summary,
    kind,
    type: candidateType,
    status,
    scopes,
    owner,
  });
  const target = resolveVaultWriteTarget(runtime.workspacePath, snapshot.manifest, located.relativePath);
  writeVaultMarkdown(target, markdown);
  enqueueCaptureBackgroundSyncIfNeeded(
    runtime.workspacePath,
    snapshot.manifest,
    target.relativePath,
    captureRecentChangesOptions,
  );
  passMemory?.push({
    id: located.nodeId,
    title,
    type: candidateType,
    status,
    relativePath: located.relativePath,
    rawMarkdown: markdown,
    scopes,
  });

  return {
    workspaceId,
    outcome: "saved-exploratory-note",
    kind,
    nodeId: located.nodeId,
    relativePath: located.relativePath,
    status,
    summaryLine: formatCaptureSummaryLine({
      outcome: "saved-exploratory-note",
      kind,
      title,
      nodeId: located.nodeId,
      relativePath: located.relativePath,
    }),
    routingTier: "scratch",
  };
}
