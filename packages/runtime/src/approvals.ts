/**
 * Three-Tier Governance Routing, Transcript Verification & Blast-Radius Guardrails (`D019`).
 *
 * Replaces WikiWiz's binary scratch-note-vs-Inbox split with:
 * - Three presets (`strict`, `balanced` default, `hands-off`) + 5 overridable category rows
 *   persisted in `.wikiwiz/config.yaml` (`approvals:` section).
 * - Immutable Always-Inbox hard floor (`ratified-deletion-or-archive`, `contradiction`,
 *   `multi-author-sync-conflict`) plus `D012` inherited/peer read-only safety.
 * - Verbatim `user_directed_quote` verification against the active session transcript when the
 *   calling harness exposes transcripts (`dsh`, `antigravity`, `claude-code`, `cursor`, `codex`),
 *   plus core-law fallback under `balanced` on non-transcript hosts.
 * - Deterministic blast-radius checks (`<= 30%` body-line deletion ratio, preserved headings,
 *   preserved `invariants:`, zero `contradicts` / tool-tag leaks) before Tier 2 auto-save.
 */

import fs from "node:fs";
import path from "node:path";

import {
  ALWAYS_INBOX_HARD_FLOOR_REASONS,
  APPROVAL_CATEGORIES,
  APPROVAL_CATEGORY_ACTIONS,
  APPROVAL_PRESETS,
  AntigravityTranscriptAdapter,
  AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO,
  CORE_LAW_NODE_TYPES,
  ClaudeCodeTranscriptAdapter,
  CodexTranscriptAdapter,
  CursorTranscriptAdapter,
  DEFAULT_APPROVAL_PRESET,
  DshSessionTranscriptAdapter,
  HUMAN_RATIFIED_STATUSES,
  isApprovalCategory,
  isApprovalCategoryAction,
  isApprovalPreset,
  parseWikiNode,
  parseWorkspaceManifest,
  parseYamlDocument,
  requiresUntrustedTranscriptTripwireInbox,
  resolveEffectiveApprovalCategoryAction,
  resolveEffectiveApprovalMap,
} from "@wikiwiz/core";
import type {
  AlwaysInboxHardFloorReason,
  ApprovalCategory,
  ApprovalCategoryAction,
  ApprovalPreset,
  ApprovalSettingsConfig,
  EpistemicStatus,
  NodeType,
  ProposalOperation,
  ProvenanceRef,
  RoutingTier,
  ScopeSelector,
  SessionTranscriptAdapter,
  WikiNode,
  WorkspaceManifest,
} from "@wikiwiz/core";

import type {
  ApprovalsUpdateSettingsParams,
  PreToolUseHarness,
  ProposalReasonPill,
  WikiWizCaptureKind,
} from "./contracts.js";
import { internalError, validationError } from "./errors.js";
import {
  CAPTURE_PROVENANCE_LINE_RE,
  computeProposalMarkdownDiffMetrics,
} from "./proposal-brief.js";
import { nodeIdFromRelativePath } from "./write.js";

/** Harnesses with local session transcript adapters verified in `@wikiwiz/core` (`D019` §3). */
export const TRANSCRIPT_CAPABLE_HARNESSES = [
  "dsh",
  "antigravity",
  "claude-code",
  "cursor",
  "codex",
] as const;

const TRANSCRIPT_CAPABLE_HARNESS_SET: ReadonlySet<string> = new Set(TRANSCRIPT_CAPABLE_HARNESSES);
const HUMAN_RATIFIED_STATUS_SET: ReadonlySet<string> = new Set(HUMAN_RATIFIED_STATUSES);
const CORE_LAW_NODE_TYPE_SET: ReadonlySet<string> = new Set(CORE_LAW_NODE_TYPES);
const CORE_GOVERNANCE_NODE_TYPE_SET: ReadonlySet<string> = new Set<NodeType>([
  "vision",
  "principle",
  "non-goal",
  "decision",
  "strategic-bet",
  "spec",
]);
const OPERATIONAL_AUTO_SAVE_NODE_TYPE_SET: ReadonlySet<string> = new Set<NodeType>([
  "architecture",
  "playbook",
  "evidence",
  "glossary",
  "env-fact",
]);

const WORKSPACE_MANIFEST_REL_PATH = ".wikiwiz/config.yaml";

/** Returns `true` when the named harness exposes local transcripts WikiWiz can verify (`D019` §3). */
export function isTranscriptVerificationSupported(harness?: string | null): boolean {
  if (typeof harness !== "string") {
    return false;
  }
  return TRANSCRIPT_CAPABLE_HARNESS_SET.has(harness.trim().toLowerCase());
}

// ============================================================================
// `.wikiwiz/config.yaml` Approval Settings Read / Validate / Atomic Write
// ============================================================================

const CATEGORY_KEY_ALIASES: Readonly<Record<string, ApprovalCategory>> = {
  housekeeping: "housekeeping",
  "factual-operational": "factual-operational",
  factual_operational: "factual-operational",
  "verified-runtime-traps": "verified-runtime-traps",
  verified_runtime_traps: "verified-runtime-traps",
  "user-directed-chat": "user-directed-chat",
  user_directed_chat: "user-directed-chat",
  "core-governance": "core-governance",
  core_governance: "core-governance",
};

function normalizeCategoryKey(rawKey: string): ApprovalCategory | null {
  const mapped = CATEGORY_KEY_ALIASES[rawKey.trim().toLowerCase()];
  if (mapped && isApprovalCategory(mapped)) {
    return mapped;
  }
  return isApprovalCategory(rawKey) ? rawKey : null;
}

function normalizeCategoryOverrides(
  rawOverrides: unknown,
): Readonly<Partial<Record<ApprovalCategory, ApprovalCategoryAction>>> | undefined {
  if (typeof rawOverrides !== "object" || rawOverrides === null || Array.isArray(rawOverrides)) {
    return undefined;
  }
  const normalized: Partial<Record<ApprovalCategory, ApprovalCategoryAction>> = {};
  for (const [key, value] of Object.entries(rawOverrides as Record<string, unknown>)) {
    const category = normalizeCategoryKey(key);
    if (category !== null && isApprovalCategoryAction(value)) {
      normalized[category] = value;
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * Reads `ApprovalSettingsConfig` from `manifest.approvals` or `.wikiwiz/config.yaml`, falling back
 * to `{ preset: "balanced" }` when omitted (`D019` invariant `default_approval_preset: "balanced"`).
 */
export function readApprovalSettings(
  workspacePath: string,
  manifest?: WorkspaceManifest | null,
): ApprovalSettingsConfig {
  if (manifest?.approvals !== undefined) {
    const preset = isApprovalPreset(manifest.approvals.preset)
      ? manifest.approvals.preset
      : DEFAULT_APPROVAL_PRESET;
    const categoryOverrides = normalizeCategoryOverrides(manifest.approvals.categoryOverrides);
    return {
      preset,
      ...(categoryOverrides !== undefined ? { categoryOverrides } : {}),
    };
  }

  try {
    const configPath = path.join(workspacePath, WORKSPACE_MANIFEST_REL_PATH);
    const raw = fs.readFileSync(configPath, "utf8");
    const doc = parseYamlDocument(raw, { relativePath: WORKSPACE_MANIFEST_REL_PATH });
    const approvalsRaw = doc.value["approvals"];
    if (typeof approvalsRaw !== "object" || approvalsRaw === null || Array.isArray(approvalsRaw)) {
      return { preset: DEFAULT_APPROVAL_PRESET };
    }
    const rec = approvalsRaw as Record<string, unknown>;
    const preset = isApprovalPreset(rec["preset"]) ? rec["preset"] : DEFAULT_APPROVAL_PRESET;
    const overridesRaw = rec["category_overrides"] ?? rec["categoryOverrides"];
    const categoryOverrides = normalizeCategoryOverrides(overridesRaw);
    return {
      preset,
      ...(categoryOverrides !== undefined ? { categoryOverrides } : {}),
    };
  } catch {
    return { preset: DEFAULT_APPROVAL_PRESET };
  }
}

/**
 * Validates and merges an incoming `approvals.updateSettings` patch onto `current`.
 * Passing `null` for a category key clears that override so it inherits the active preset.
 */
export function validateApprovalSettingsUpdate(
  current: ApprovalSettingsConfig,
  params: ApprovalsUpdateSettingsParams,
): ApprovalSettingsConfig {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw validationError("approvals.updateSettings requires an options object.");
  }

  let preset: ApprovalPreset = isApprovalPreset(current.preset)
    ? current.preset
    : DEFAULT_APPROVAL_PRESET;
  if (params.preset !== undefined) {
    if (!isApprovalPreset(params.preset)) {
      throw validationError(
        `approvals.updateSettings \`preset\` must be one of: ${APPROVAL_PRESETS.join(", ")}.`,
        { preset: params.preset },
      );
    }
    preset = params.preset;
  }

  const nextOverrides: Partial<Record<ApprovalCategory, ApprovalCategoryAction>> = {
    ...(current.categoryOverrides ?? {}),
  };

  if (params.categoryOverrides !== undefined) {
    if (
      typeof params.categoryOverrides !== "object" ||
      params.categoryOverrides === null ||
      Array.isArray(params.categoryOverrides)
    ) {
      throw validationError(
        "approvals.updateSettings `categoryOverrides` must be an object mapping category keys to actions or null.",
      );
    }
    for (const [key, value] of Object.entries(params.categoryOverrides)) {
      if (!isApprovalCategory(key)) {
        throw validationError(
          `approvals.updateSettings unknown category "${key}" (expected one of: ${APPROVAL_CATEGORIES.join(", ")}).`,
          { category: key },
        );
      }
      if (value === null) {
        delete nextOverrides[key];
        continue;
      }
      if (value === undefined) {
        continue;
      }
      if (!isApprovalCategoryAction(value)) {
        throw validationError(
          `approvals.updateSettings action for "${key}" must be one of: ${APPROVAL_CATEGORY_ACTIONS.join(", ")} (or null to reset).`,
          { category: key, action: value },
        );
      }
      nextOverrides[key] = value;
    }
  }

  const hasOverrides = Object.keys(nextOverrides).length > 0;
  return {
    preset,
    ...(hasOverrides ? { categoryOverrides: nextOverrides } : {}),
  };
}

function renderApprovalsYamlSection(settings: ApprovalSettingsConfig): string[] {
  const lines = ["approvals:", `  preset: ${settings.preset}`];
  const overrides = settings.categoryOverrides;
  if (overrides !== undefined) {
    const orderedKeys = APPROVAL_CATEGORIES.filter((cat) => overrides[cat] !== undefined);
    if (orderedKeys.length > 0) {
      lines.push("  category_overrides:");
      for (const cat of orderedKeys) {
        lines.push(`    ${cat}: ${overrides[cat]}`);
      }
    }
  }
  return lines;
}

function upsertApprovalsSectionInYaml(rawYaml: string, settings: ApprovalSettingsConfig): string {
  const normalized = rawYaml.replace(/\r\n/gu, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const approvalsBlock = renderApprovalsYamlSection(settings);
  const startIdx = lines.findIndex((line) => /^approvals:\s*(?:#.*)?$/u.test(line));
  if (startIdx >= 0) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length) {
      const line = lines[endIdx]!;
      if (line.length === 0 || /^\s+/u.test(line) || /^\s*#/u.test(line)) {
        endIdx += 1;
      } else {
        break;
      }
    }
    const nextLines = [...lines.slice(0, startIdx), ...approvalsBlock, ...lines.slice(endIdx)];
    return `${nextLines.join("\n")}\n`;
  }

  const modelTiersIdx = lines.findIndex((line) => /^model_tiers:\s*(?:#.*)?$/u.test(line));
  if (modelTiersIdx >= 0) {
    const nextLines = [
      ...lines.slice(0, modelTiersIdx),
      ...approvalsBlock,
      ...lines.slice(modelTiersIdx),
    ];
    return `${nextLines.join("\n")}\n`;
  }

  return `${[...lines, ...approvalsBlock].join("\n")}\n`;
}

/**
 * Atomically persists `ApprovalSettingsConfig` into `<workspacePath>/.wikiwiz/config.yaml`,
 * preserving all sibling manifest sections (`storage`, `planning`, `connections`, `model_tiers`).
 */
export function writeApprovalSettings(
  workspacePath: string,
  settings: ApprovalSettingsConfig,
): string {
  const configPath = path.join(workspacePath, WORKSPACE_MANIFEST_REL_PATH);
  if (!fs.existsSync(configPath)) {
    throw validationError(
      "approvals.updateSettings requires an initialized WikiWiz workspace (.wikiwiz/config.yaml).",
      { workspacePath },
    );
  }
  const existingYaml = fs.readFileSync(configPath, "utf8");
  const nextYaml = upsertApprovalsSectionInYaml(existingYaml, settings);
  const roundTrip = parseWorkspaceManifest(nextYaml, { relativePath: WORKSPACE_MANIFEST_REL_PATH });
  if (roundTrip.manifest === null) {
    throw internalError("Updated config.yaml failed manifest round-trip validation.", {
      diagnostics: roundTrip.diagnostics,
    });
  }

  const dir = path.dirname(configPath);
  const tempPath = path.join(dir, `.config.yaml.tmp.${process.pid}.${Date.now()}`);
  try {
    fs.writeFileSync(tempPath, nextYaml, "utf8");
    fs.renameSync(tempPath, configPath);
  } catch (error) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup.
    }
    throw internalError(
      `Failed to write ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return configPath;
}

// ============================================================================
// Active Session Transcript Quote Verification (`D019` §3)
// ============================================================================

export interface TranscriptHumanTurnsResult {
  readonly supported: boolean;
  readonly harness?: string;
  readonly humanTurns: readonly string[];
}

export type TranscriptVerificationReader = (input: {
  readonly workspacePath: string;
  readonly sessionId?: string;
  readonly harness?: PreToolUseHarness | string;
  readonly signal?: AbortSignal;
}) => Promise<TranscriptHumanTurnsResult> | TranscriptHumanTurnsResult;

export interface VerifyTranscriptQuoteInput {
  readonly workspacePath: string;
  readonly quote?: string | null;
  readonly sessionId?: string;
  readonly harness?: PreToolUseHarness | string;
  readonly transcriptReader?: TranscriptVerificationReader;
  readonly signal?: AbortSignal;
}

export interface TranscriptQuoteVerificationResult {
  readonly hasQuote: boolean;
  readonly quote: string | null;
  readonly supported: boolean;
  readonly verified: boolean;
  readonly reason?: string;
}

function normalizeTranscriptText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * Checks whether `quote` appears verbatim (modulo whitespace collapsing) in any human turn.
 */
export function matchesVerbatimQuoteInTurns(
  quote: string,
  humanTurns: readonly string[],
): boolean {
  const normalizedQuote = normalizeTranscriptText(quote);
  if (normalizedQuote.length === 0) {
    return false;
  }
  for (const turn of humanTurns) {
    if (typeof turn !== "string") {
      continue;
    }
    if (normalizeTranscriptText(turn).includes(normalizedQuote)) {
      return true;
    }
  }
  return false;
}

function createTranscriptAdapterForHarness(harness: string): SessionTranscriptAdapter | null {
  switch (harness.trim().toLowerCase()) {
    case "dsh":
      return new DshSessionTranscriptAdapter();
    case "antigravity":
      return new AntigravityTranscriptAdapter();
    case "claude-code":
      return new ClaudeCodeTranscriptAdapter();
    case "codex":
      return new CodexTranscriptAdapter();
    case "cursor":
      return new CursorTranscriptAdapter();
    default:
      return null;
  }
}

async function readDefaultTranscriptHumanTurns(input: {
  readonly workspacePath: string;
  readonly sessionId?: string;
  readonly harness?: string;
  readonly signal?: AbortSignal;
}): Promise<TranscriptHumanTurnsResult> {
  if (!input.harness || !isTranscriptVerificationSupported(input.harness)) {
    return {
      supported: false,
      ...(input.harness !== undefined ? { harness: input.harness } : {}),
      humanTurns: [],
    };
  }
  const adapter = createTranscriptAdapterForHarness(input.harness);
  if (adapter === null) {
    return { supported: false, harness: input.harness, humanTurns: [] };
  }

  try {
    const discovered = await adapter.discoverSessions({
      workspaceRoot: input.workspacePath,
      ...(input.sessionId !== undefined && input.sessionId.trim().length > 0
        ? { sessionId: input.sessionId.trim() }
        : {}),
      limit: input.sessionId ? 5 : 2,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });

    const targetSessionId = input.sessionId?.trim();
    const matching =
      targetSessionId && targetSessionId.length > 0
        ? discovered.filter((artifact) => artifact.sessionId === targetSessionId)
        : discovered.slice(0, 1);

    const humanTurns: string[] = [];
    for (const artifact of matching) {
      const slice = await adapter.readIncrementalSlice(artifact, -1, input.signal);
      for (const turn of slice.humanTurns) {
        if (typeof turn.text === "string" && turn.text.trim().length > 0) {
          humanTurns.push(turn.text);
        }
      }
    }
    return { supported: true, harness: input.harness, humanTurns };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    return { supported: true, harness: input.harness, humanTurns: [] };
  }
}

/**
 * Verifies a `user_directed_quote` against the active session transcript when available (`D019` §3).
 * Never trusts caller-supplied `transcriptVerified` booleans.
 */
export async function verifyTranscriptQuote(
  input: VerifyTranscriptQuoteInput,
): Promise<TranscriptQuoteVerificationResult> {
  const quote = typeof input.quote === "string" ? input.quote.trim() : "";
  const hasQuote = quote.length > 0;
  const fallbackSupported = isTranscriptVerificationSupported(input.harness);

  if (!hasQuote) {
    return {
      hasQuote: false,
      quote: null,
      supported: fallbackSupported,
      verified: false,
      reason: "missing-quote",
    };
  }

  const turnsResult = input.transcriptReader
    ? await input.transcriptReader({
        workspacePath: input.workspacePath,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.harness !== undefined ? { harness: input.harness } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      })
    : await readDefaultTranscriptHumanTurns({
        workspacePath: input.workspacePath,
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.harness !== undefined ? { harness: input.harness } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });

  if (!turnsResult.supported) {
    return {
      hasQuote: true,
      quote,
      supported: false,
      verified: false,
      reason: "non-transcript-host",
    };
  }

  const matched = matchesVerbatimQuoteInTurns(quote, turnsResult.humanTurns);
  return {
    hasQuote: true,
    quote,
    supported: true,
    verified: matched,
    ...(matched ? {} : { reason: "quote-not-found-in-transcript" }),
  };
}

// ============================================================================
// Blast-Radius Guardrails & Three-Tier Approval Routing (`D019` §1–§4)
// ============================================================================

export interface OperationalBlastRadiusResult {
  readonly passed: boolean;
  readonly deletionRatio: number;
  readonly removedHeadings: readonly string[];
  readonly failureCode?:
    | "deletion-ratio-exceeded"
    | "heading-removed"
    | "invariants-modified"
    | "contradiction"
    | "structural-validation-failed";
  readonly explanation?: string;
}

const FRONTMATTER_CONTRADICTS_RE = /^\s*contradicts\s*:/mu;
const FRONTMATTER_NEEDS_REVIEW_TRUE_RE = /^\s*needs_review\s*:\s*true\s*$/mu;

function extractRawFrontmatter(markdown: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown.trim());
  return match?.[1] ?? "";
}

function stableInvariantsSignature(invariants: Readonly<Record<string, unknown>>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(invariants).sort()) {
    sorted[key] = invariants[key];
  }
  return JSON.stringify(sorted);
}

/**
 * Evaluates the four `D019` §4 deterministic blast-radius checks for an update to an operational
 * `active-truth` doc (`architecture`, `playbook`, `home`, `env-fact`, `glossary`, `evidence`).
 */
export function evaluateOperationalBlastRadius(input: {
  readonly operation: ProposalOperation;
  readonly targetNodeId: string;
  readonly targetRelativePath: string;
  readonly proposedMarkdown: string;
  readonly existingNode: WikiNode | null;
  readonly workspaceId?: string;
  readonly enforceOperationalLimits?: boolean;
}): OperationalBlastRadiusResult {
  const metrics = computeProposalMarkdownDiffMetrics(
    input.existingNode?.rawMarkdown ?? null,
    input.proposedMarkdown,
  );

  // Check 4: Structural validation (always enforced for every Tier 2 auto-save).
  if (CAPTURE_PROVENANCE_LINE_RE.test(input.proposedMarkdown)) {
    CAPTURE_PROVENANCE_LINE_RE.lastIndex = 0;
    return {
      passed: false,
      deletionRatio: metrics.deletionRatio,
      removedHeadings: metrics.removedHeadings,
      failureCode: "structural-validation-failed",
      explanation: "Contains tool-tag provenance prose — held for cleanup in Inbox.",
    };
  }
  CAPTURE_PROVENANCE_LINE_RE.lastIndex = 0;

  if (nodeIdFromRelativePath(input.targetRelativePath).toLowerCase() !== input.targetNodeId.toLowerCase()) {
    return {
      passed: false,
      deletionRatio: metrics.deletionRatio,
      removedHeadings: metrics.removedHeadings,
      failureCode: "structural-validation-failed",
      explanation: "Target path does not match node ID — held for your review.",
    };
  }

  const parsed = parseWikiNode({
    rawMarkdown: input.proposedMarkdown,
    relativePath: input.targetRelativePath,
    workspaceId: input.workspaceId ?? "local",
    vaultRole: "product-workspace",
    inherited: false,
    sourceRef: "worktree",
    commitSha: null,
    blobSha: null,
  });
  const errors = parsed.diagnostics.filter((d) => d.severity === "error");
  if (parsed.node === null || errors.length > 0 || parsed.node.id !== input.targetNodeId) {
    return {
      passed: false,
      deletionRatio: metrics.deletionRatio,
      removedHeadings: metrics.removedHeadings,
      failureCode: "structural-validation-failed",
      explanation: "Failed structural frontmatter validation — held for your review.",
    };
  }

  // Check 3: Contradictions or needs_review flags.
  if (
    input.operation === "flag-needs-review" ||
    parsed.node.needsReview === true ||
    (parsed.node.links.contradicts?.length ?? 0) > 0
  ) {
    return {
      passed: false,
      deletionRatio: metrics.deletionRatio,
      removedHeadings: metrics.removedHeadings,
      failureCode: "contradiction",
      explanation: "Introduces a contradiction or needs-review flag — held for your judgment.",
    };
  }

  if (input.enforceOperationalLimits !== false && input.existingNode !== null) {
    // Check 1: Line deletion ratio (>30%) & top-level heading preservation.
    if (metrics.deletionRatio > AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO) {
      const pct = Math.round(metrics.deletionRatio * 100);
      return {
        passed: false,
        deletionRatio: metrics.deletionRatio,
        removedHeadings: metrics.removedHeadings,
        failureCode: "deletion-ratio-exceeded",
        explanation: `Large rewrite of a live doc (removes ${pct}% of body lines) — held for your review.`,
      };
    }
    if (metrics.removedHeadings.length > 0) {
      return {
        passed: false,
        deletionRatio: metrics.deletionRatio,
        removedHeadings: metrics.removedHeadings,
        failureCode: "heading-removed",
        explanation: `Removes section "${metrics.removedHeadings[0]}" from a live doc — held for your review.`,
      };
    }

    // Check 2: `invariants:` frontmatter keys must not be altered or removed.
    const beforeInvariants = stableInvariantsSignature(input.existingNode.invariants);
    const afterInvariants = stableInvariantsSignature(parsed.node.invariants);
    if (beforeInvariants !== afterInvariants) {
      return {
        passed: false,
        deletionRatio: metrics.deletionRatio,
        removedHeadings: metrics.removedHeadings,
        failureCode: "invariants-modified",
        explanation: "Alters or removes invariants frontmatter — held for your review.",
      };
    }
  }

  return {
    passed: true,
    deletionRatio: metrics.deletionRatio,
    removedHeadings: metrics.removedHeadings,
  };
}

function hasNarrowGovernedScopes(scopes: readonly ScopeSelector[] | undefined): boolean {
  if (!scopes || scopes.length === 0) {
    return false;
  }
  const REPO_WIDE_WILDCARDS = new Set([
    "path:**",
    "path:**/*",
    "path:*",
    "path:.",
    "path:./",
    "domain:*",
    "surface:*",
    "gate:*",
  ]);
  return scopes.every((scope) => !REPO_WIDE_WILDCARDS.has(scope.trim().toLowerCase()));
}

function hasEmpiricalRuntimeTrapProvenance(
  provenanceRefs: readonly ProvenanceRef[] | undefined,
  proposedMarkdown: string,
): boolean {
  if (provenanceRefs && provenanceRefs.length > 0) {
    for (const ref of provenanceRefs) {
      if (ref.kind === "git-commit" || ref.kind === "file-path") {
        return true;
      }
      if (typeof ref.excerpt === "string" && ref.excerpt.trim().length > 0) {
        return true;
      }
    }
  }
  // Also accept explicit empirical evidence markers inside a structured trap body when paired with
  // provenance refs (e.g., error output or failing test command cited in prose).
  const hasEvidenceMarker =
    /(?:error|exception|failed|exit code|stack|stderr|test\s+failed)/iu.test(proposedMarkdown) &&
    /(?:`|packages\/|src\/|test\/|\.ts|\.js|line\s+\d+)/iu.test(proposedMarkdown);
  return hasEvidenceMarker && (provenanceRefs?.length ?? 0) > 0;
}

function isHousekeepingProposal(input: {
  readonly operation: ProposalOperation;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly existingNode: WikiNode | null;
  readonly structuredPatch?: Readonly<Record<string, unknown>> | null;
}): boolean {
  if (input.structuredPatch?.housekeeping === true) {
    return true;
  }
  const existingStatus = input.existingNode?.status;
  const isArchivingNonRatified =
    (input.operation === "archive-node" || input.candidateEpistemicStatus === "archived") &&
    (existingStatus === "exploratory" ||
      existingStatus === "hypothesis" ||
      (input.existingNode === null && input.candidateNodeType === "note"));
  if (isArchivingNonRatified) {
    return true;
  }
  return false;
}

/**
 * Classifies a candidate knowledge update into one of the five `D019` §2 `ApprovalCategory` keys.
 */
export function classifyApprovalCategory(input: {
  readonly operation: ProposalOperation;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetNodeId: string;
  readonly existingNode: WikiNode | null;
  readonly userDirectedQuote?: string | null;
  readonly structuredPatch?: Readonly<Record<string, unknown>> | null;
}): ApprovalCategory {
  if (typeof input.userDirectedQuote === "string" && input.userDirectedQuote.trim().length > 0) {
    return "user-directed-chat";
  }

  if (isHousekeepingProposal(input)) {
    return "housekeeping";
  }

  if (
    input.operation === "create-node" &&
    input.candidateNodeType === "landmine" &&
    input.existingNode === null
  ) {
    return "verified-runtime-traps";
  }

  if (
    input.operation === "supersede-node" ||
    CORE_GOVERNANCE_NODE_TYPE_SET.has(input.candidateNodeType) ||
    (input.existingNode !== null && CORE_GOVERNANCE_NODE_TYPE_SET.has(input.existingNode.type)) ||
    input.candidateEpistemicStatus === "ratified-decision"
  ) {
    return "core-governance";
  }

  if (
    OPERATIONAL_AUTO_SAVE_NODE_TYPE_SET.has(input.candidateNodeType) ||
    input.targetNodeId === "home" ||
    (input.existingNode !== null && OPERATIONAL_AUTO_SAVE_NODE_TYPE_SET.has(input.existingNode.type))
  ) {
    return "factual-operational";
  }

  return "factual-operational";
}

export interface EvaluateApprovalRoutingInput {
  readonly settings: ApprovalSettingsConfig;
  readonly operation: ProposalOperation;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
  readonly targetNodeId: string;
  readonly targetRelativePath: string;
  readonly proposedMarkdown: string;
  readonly existingNode: WikiNode | null;
  readonly baseContentSha256?: string | null;
  readonly scopes?: readonly ScopeSelector[];
  readonly provenanceRefs?: readonly ProvenanceRef[];
  readonly structuredPatch?: Readonly<Record<string, unknown>> | null;
  readonly captureKind?: WikiWizCaptureKind;
  readonly flagsContradiction?: boolean;
  readonly isSyncConflict?: boolean;
  readonly userDirectedQuote?: string | null;
  readonly producerId?: string | null;
  readonly transcriptVerification?: {
    readonly supported: boolean;
    readonly verified: boolean;
  } | null;
  readonly hasDurableReceiptStore?: boolean;
  readonly workspaceId?: string;
  readonly hostLabel?: string;
  readonly harness?: PreToolUseHarness | string;
}

function resolveNonTranscriptHostLabel(
  hostLabel?: string,
  harness?: PreToolUseHarness | string,
): string {
  const explicit = typeof hostLabel === "string" ? hostLabel.trim() : "";
  if (explicit.length > 0) {
    return explicit;
  }
  const normalizedHarness = typeof harness === "string" ? harness.trim() : "";
  if (normalizedHarness.length === 0) {
    return "this host";
  }
  switch (normalizedHarness.toLowerCase()) {
    case "vscode":
    case "vscode-copilot":
      return "VS Code Copilot";
    case "code-oss":
      return "Code-OSS";
    case "antigravity":
      return "Antigravity";
    case "claude-code":
      return "Claude Code";
    case "cursor":
      return "Cursor";
    case "codex":
      return "Codex";
    case "dsh":
      return "DSH";
    default:
      return normalizedHarness;
  }
}

export interface ApprovalRoutingDecision {
  readonly tier: RoutingTier;
  readonly category: ApprovalCategory;
  readonly effectiveAction: ApprovalCategoryAction;
  readonly hardFloorReason?: AlwaysInboxHardFloorReason;
  readonly transcriptVerified?: boolean;
  readonly reasonPillHint?: ProposalReasonPill;
  readonly escalationNote?: string;
  readonly deletionRatio?: number;
}

function detectsProposedContradiction(markdown: string): boolean {
  const frontmatter = extractRawFrontmatter(markdown);
  if (frontmatter.length === 0) {
    return false;
  }
  return FRONTMATTER_CONTRADICTS_RE.test(frontmatter) || FRONTMATTER_NEEDS_REVIEW_TRUE_RE.test(frontmatter);
}

/**
 * Pure `D019` routing evaluator deciding `"scratch" | "auto-saved" | "inbox"` plus grounded
 * escalation explanations and transcript-verification status.
 */
export function evaluateApprovalRouting(
  input: EvaluateApprovalRoutingInput,
): ApprovalRoutingDecision {
  const category = classifyApprovalCategory(input);
  const effectiveAction = resolveEffectiveApprovalCategoryAction(input.settings, category);
  const trimmedQuote =
    typeof input.userDirectedQuote === "string" && input.userDirectedQuote.trim().length > 0
      ? input.userDirectedQuote.trim()
      : null;

  // 0. `D012` federated safety: non-local inherited/peer docs may never auto-save locally.
  if (input.existingNode?.provenance.inherited === true) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      escalationNote: "Inherited or peer document cannot be modified directly — staged in Inbox.",
    };
  }

  // 1. Always-Inbox hard floor (`D019` §2 — immutable across all presets including `hands-off`).
  const existingIsRatified =
    input.existingNode !== null && HUMAN_RATIFIED_STATUS_SET.has(input.existingNode.status);
  const isArchiveOrDeletion =
    input.operation === "archive-node" ||
    input.candidateEpistemicStatus === "archived" ||
    (input.candidateEpistemicStatus === "superseded" && input.operation !== "supersede-node");

  if (existingIsRatified && isArchiveOrDeletion) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      hardFloorReason: "ratified-deletion-or-archive",
      reasonPillHint: "deletion",
      escalationNote:
        "Archiving or retiring an active truth document always requires your sign-off in Inbox.",
    };
  }

  if (
    input.operation === "flag-needs-review" ||
    input.flagsContradiction === true ||
    detectsProposedContradiction(input.proposedMarkdown)
  ) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      hardFloorReason: "contradiction",
      reasonPillHint: "conflict",
      escalationNote: "Contradictions and review flags always wait in Inbox.",
    };
  }

  if (
    input.isSyncConflict === true ||
    (typeof input.baseContentSha256 === "string" &&
      input.baseContentSha256.trim().length > 0 &&
      input.existingNode !== null &&
      input.existingNode.provenance.contentSha256 !== input.baseContentSha256.trim())
  ) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      hardFloorReason: "multi-author-sync-conflict",
      reasonPillHint: "team-conflict",
      escalationNote: "Document changed on disk since staging — held in Inbox to avoid overwriting edits.",
    };
  }

  // 1b. `D019` Sprint 19 untrusted-transcript Tripwire fence (`WOS-201` / `WOS-206`):
  // Background transcript/harvester producers may never auto-save into Turn-1 Tripwire guardrail
  // types (`landmine`, `decision`) or `ratified-decision`, even under `balanced` or `hands-off`
  // or when attempting to spoof a `userDirectedQuote`.
  if (
    typeof input.producerId === "string" &&
    requiresUntrustedTranscriptTripwireInbox({
      producerId: input.producerId,
      candidateNodeType: input.candidateNodeType,
      candidateEpistemicStatus: input.candidateEpistemicStatus,
    })
  ) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      reasonPillHint: "needs-quick-ok",
      escalationNote:
        `Untrusted background transcript producer "${input.producerId}" cannot auto-save ` +
        `Tripwire guardrail (${input.candidateNodeType} / ${input.candidateEpistemicStatus}) — held for your sign-off in Inbox.`,
    };
  }

  // 2. Tier 1 autonomous scratch (`working-note` / `design-research` net-new exploratory capture).
  if (
    trimmedQuote === null &&
    input.existingNode === null &&
    input.operation === "create-node" &&
    input.candidateEpistemicStatus === "exploratory" &&
    (input.captureKind === "working-note" || input.captureKind === "design-research")
  ) {
    return {
      tier: "scratch",
      category,
      effectiveAction,
    };
  }

  // 3. `user-directed-chat` verification & non-transcript core-law balance (`D019` §3).
  if (category === "user-directed-chat" && trimmedQuote !== null) {
    if (effectiveAction === "inbox") {
      return {
        tier: "inbox",
        category,
        effectiveAction,
        ...(input.transcriptVerification !== undefined && input.transcriptVerification !== null
          ? { transcriptVerified: input.transcriptVerification.verified }
          : {}),
        escalationNote: "Chat directives are set to Wait in Inbox under your current approval settings.",
      };
    }

    const verification = input.transcriptVerification;
    if (verification?.supported === true) {
      if (!verification.verified) {
        return {
          tier: "inbox",
          category,
          effectiveAction,
          transcriptVerified: false,
          reasonPillHint: "needs-quick-ok",
          escalationNote:
            "Quoted chat directive could not be verified in the active session transcript — held in Inbox.",
        };
      }
      // Verified verbatim quote in transcript -> run structural validation, then auto-save if durable store exists.
      const structural = evaluateOperationalBlastRadius({
        operation: input.operation,
        targetNodeId: input.targetNodeId,
        targetRelativePath: input.targetRelativePath,
        proposedMarkdown: input.proposedMarkdown,
        existingNode: input.existingNode,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        enforceOperationalLimits: false,
      });
      if (!structural.passed) {
        return {
          tier: "inbox",
          category,
          effectiveAction,
          transcriptVerified: true,
          ...(structural.explanation !== undefined ? { escalationNote: structural.explanation } : {}),
        };
      }
      if (input.hasDurableReceiptStore !== true) {
        return {
          tier: "inbox",
          category,
          effectiveAction,
          transcriptVerified: true,
        };
      }
      return {
        tier: "auto-saved",
        category,
        effectiveAction,
        transcriptVerified: true,
        ...(structural.deletionRatio > 0 ? { deletionRatio: structural.deletionRatio } : {}),
      };
    }

    // Non-transcript host (e.g. Code-OSS / Tier-2 preview / transcript unavailable).
    const isCoreLaw =
      CORE_LAW_NODE_TYPE_SET.has(input.candidateNodeType) ||
      (input.existingNode !== null && CORE_LAW_NODE_TYPE_SET.has(input.existingNode.type));
    const effectivePreset = isApprovalPreset(input.settings.preset)
      ? input.settings.preset
      : DEFAULT_APPROVAL_PRESET;

    if (effectivePreset === "balanced" && isCoreLaw) {
      const host = resolveNonTranscriptHostLabel(input.hostLabel, input.harness);
      return {
        tier: "inbox",
        category,
        effectiveAction,
        transcriptVerified: false,
        reasonPillHint: "needs-quick-ok",
        escalationNote: `Held for a quick OK — ${host} doesn't let WikiWiz verify chat quotes automatically for core decisions.`,
      };
    }

    // Operational/tactical doc under `balanced`, or any non-hard-floor doc under `hands-off`.
    const structural = evaluateOperationalBlastRadius({
      operation: input.operation,
      targetNodeId: input.targetNodeId,
      targetRelativePath: input.targetRelativePath,
      proposedMarkdown: input.proposedMarkdown,
      existingNode: input.existingNode,
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      enforceOperationalLimits: false,
    });
    if (!structural.passed) {
      return {
        tier: "inbox",
        category,
        effectiveAction,
        transcriptVerified: false,
        ...(structural.explanation !== undefined ? { escalationNote: structural.explanation } : {}),
      };
    }
    if (input.hasDurableReceiptStore !== true) {
      return {
        tier: "inbox",
        category,
        effectiveAction,
        transcriptVerified: false,
      };
    }
    return {
      tier: "auto-saved",
      category,
      effectiveAction,
      transcriptVerified: false,
    };
  }

  // 4. Category policy check (`strict` / `balanced` / `hands-off` + overrides).
  if (effectiveAction === "inbox") {
    return {
      tier: "inbox",
      category,
      effectiveAction,
    };
  }

  // 5. Verified runtime traps (`D019` §2 #3: empirical provenance + narrow scopes required).
  if (category === "verified-runtime-traps") {
    const hasEvidence = hasEmpiricalRuntimeTrapProvenance(
      input.provenanceRefs,
      input.proposedMarkdown,
    );
    const narrowScopes = hasNarrowGovernedScopes(input.scopes);
    if (!hasEvidence || !narrowScopes) {
      return {
        tier: "inbox",
        category,
        effectiveAction,
        escalationNote:
          "New guardrail lacks concrete empirical evidence or narrow scopes — held for your review.",
      };
    }
  }

  // 6. Deterministic blast-radius guardrails (`D019` §4).
  // Autonomous operational updates still enforce `D019` §4 blast-radius limits under `hands-off`.
  const enforceOperationalLimits = true;
  const blastRadius = evaluateOperationalBlastRadius({
    operation: input.operation,
    targetNodeId: input.targetNodeId,
    targetRelativePath: input.targetRelativePath,
    proposedMarkdown: input.proposedMarkdown,
    existingNode: input.existingNode,
    ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    enforceOperationalLimits,
  });

  if (!blastRadius.passed) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      ...(blastRadius.deletionRatio > 0 ? { deletionRatio: blastRadius.deletionRatio } : {}),
      ...(blastRadius.failureCode === "deletion-ratio-exceeded"
        ? { reasonPillHint: "large-rewrite" as const }
        : {}),
      ...(blastRadius.explanation !== undefined ? { escalationNote: blastRadius.explanation } : {}),
    };
  }

  if (input.hasDurableReceiptStore !== true) {
    return {
      tier: "inbox",
      category,
      effectiveAction,
      ...(blastRadius.deletionRatio > 0 ? { deletionRatio: blastRadius.deletionRatio } : {}),
    };
  }

  return {
    tier: "auto-saved",
    category,
    effectiveAction,
    ...(blastRadius.deletionRatio > 0 ? { deletionRatio: blastRadius.deletionRatio } : {}),
  };
}

/**
 * Async wrapper combining `verifyTranscriptQuote` with `evaluateApprovalRouting`.
 */
export async function evaluateApprovalRoutingWithTranscript(
  input: Omit<EvaluateApprovalRoutingInput, "transcriptVerification"> & {
    readonly workspacePath: string;
    readonly sessionId?: string;
    readonly harness?: PreToolUseHarness | string;
    readonly transcriptReader?: TranscriptVerificationReader;
    readonly signal?: AbortSignal;
  },
): Promise<ApprovalRoutingDecision> {
  const transcriptVerification =
    typeof input.userDirectedQuote === "string" && input.userDirectedQuote.trim().length > 0
      ? await verifyTranscriptQuote({
          workspacePath: input.workspacePath,
          quote: input.userDirectedQuote,
          ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
          ...(input.harness !== undefined ? { harness: input.harness } : {}),
          ...(input.transcriptReader !== undefined
            ? { transcriptReader: input.transcriptReader }
            : {}),
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        })
      : null;

  return evaluateApprovalRouting({
    ...input,
    ...(input.harness !== undefined ? { harness: input.harness } : {}),
    transcriptVerification:
      transcriptVerification === null
        ? null
        : {
            supported: transcriptVerification.supported,
            verified: transcriptVerification.verified,
          },
  });
}

export {
  ALWAYS_INBOX_HARD_FLOOR_REASONS,
  resolveEffectiveApprovalCategoryAction,
  resolveEffectiveApprovalMap,
};
