/**
 * `proposals_submit` model-facing Host tool (`WOS-5`, `arch-dsh-plugin-contracts` §2.1).
 *
 * The ONLY write path agents get: stage a candidate Context Diff into
 * `.wikiwiz/staging.sqlite` for human Ratification Inbox triage (`D003` Tiered Epistemic
 * Governance). It never mutates canonical `wiki/` Markdown and therefore can never silently promote
 * `active-truth` / `ratified-decision` content or rewrite HUMAN_GOVERNED node types — humans
 * accept, edit-and-ratify, or reject the staged card (or commit Markdown themselves).
 */

import type { ApprovalSettingsConfig, RecentChangesStore } from "@wikiwiz/core";

import { verifyTranscriptQuote } from "../approvals.js";
import type { TranscriptVerificationReader } from "../approvals.js";
import { defineWikiWizTool } from "./define-tool.js";
import type {
  WikiWizAuthorParameterMap,
  WikiWizJsonSchemaNode,
  WikiWizToolCallContext,
} from "../contracts.js";
import {
  EPISTEMIC_STATUSES,
  NODE_TYPES,
  PROPOSAL_OPERATIONS,
  PROPOSAL_PRODUCER_TIERS,
  PROVENANCE_REF_KINDS,
  ROUTING_TIERS,
  parseScopeSelector,
} from "../contracts.js";
import type {
  EpistemicStatus,
  NodeType,
  ProposalOperation,
  ProposalProducerTier,
  ProposalSubmission,
  ProposalsSubmitToolArgs,
  ProposalsSubmitToolOutput,
  ProvenanceRef,
  ProvenanceRefKind,
  ScopeSelector,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { stampCaptureCheckpoint } from "../distill/stamp.js";
import { assertNotAborted, describeCaller, resolveToolWorkspacePath } from "../runtime.js";
import { submitProposal } from "../service/proposals.js";
import {
  asArgsRecord,
  readOptionalEnum,
  readOptionalNumber,
  readOptionalObjectArray,
  readOptionalString,
  readOptionalStringArray,
  readRequiredEnum,
  readRequiredString,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";

/** Tool name registered on the Host `ctx.tools` plane. */
export const PROPOSALS_SUBMIT_TOOL_NAME = "proposals_submit" as const;

/** Default producer identity when the caller does not supply one. */
export const DEFAULT_PROPOSAL_PRODUCER_ID = "dsh-session" as const;

/** Default producer tier: WikiWiz tools run in `[Economy]`/`[Frontier]` sessions; economy is the safe default. */
export const DEFAULT_PROPOSAL_MODEL_TIER: ProposalProducerTier = "economy";

const MAX_RATIONALE_CHARS = 8_000;

const parameters: WikiWizAuthorParameterMap = {
  operation: {
    type: "string",
    enum: PROPOSAL_OPERATIONS,
    description:
      'Proposed change: "create-node", "patch-node", "supersede-node", "flag-needs-review", or "archive-node".',
    required: true,
  },
  target_node_id: {
    type: "string",
    description: 'Node ID being created, patched, superseded, flagged, or archived.',
    required: true,
  },
  supersedes_node_id: {
    type: "string",
    description: 'Older node ID replaced by this proposal (required when operation is "supersede-node").',
  },
  candidate_node_type: {
    type: "string",
    enum: NODE_TYPES,
    description: "Canonical node type of the proposed node.",
    required: true,
  },
  candidate_epistemic_status: {
    type: "string",
    enum: EPISTEMIC_STATUSES,
    description:
      "Proposed epistemic status. Staged proposals are never auto-promoted; a human ratifies active-truth / ratified-decision.",
    required: true,
  },
  target_relative_path: {
    type: "string",
    description: 'Vault-relative Markdown path, e.g. "wiki/landmines/landmine-sqlite-dqs.md".',
    required: true,
  },
  proposed_markdown: {
    type: "string",
    description: "Complete proposed Markdown document (frontmatter + body) for Inbox preview and ratification.",
    required: true,
  },
  rationale: {
    type: "string",
    description: "Why this Context Diff is proposed; shown to the human reviewer.",
    required: true,
  },
  producer_id: {
    type: "string",
    description: 'Producer identity (defaults to "dsh-session").',
  },
  model_tier: {
    type: "string",
    enum: PROPOSAL_PRODUCER_TIERS,
    description: 'Cognitive posture of the producer ("economy" default, "frontier", or "human").',
  },
  confidence: {
    type: "number",
    description: "Optional confidence score in [0.0, 1.0].",
  },
  scopes: {
    type: "array",
    items: { type: "string" },
    description: 'Governed scopes covered by the change, e.g. ["path:packages/dsh-plugin/**"].',
  },
  provenance_refs: {
    type: "array",
    items: {
      type: "object",
      properties: {
        uri: { type: "string" },
        kind: { type: "string", enum: PROVENANCE_REF_KINDS },
        excerpt: { type: "string" },
      },
      required: ["uri", "kind"],
      additionalProperties: false,
    },
    description:
      "Supporting execution receipts (work-ref / git-commit / dsh-session URIs). Defaults to the calling DSH session.",
  },
  base_content_sha256: {
    type: "string",
    description: "Optional 64-char SHA-256 hex digest of the existing target Markdown for optimistic CAS conflict detection.",
  },
  summary: {
    type: "string",
    description:
      "Optional 1-2 crisp plain-English sentences describing what is changing (without repeating the doc title).",
  },
  implications: {
    type: "array",
    items: { type: "string" },
    description: "Optional 1-2 short plain-English downstream consequence points for the Inbox brief.",
  },
  user_directed_quote: {
    type: "string",
    description:
      "Optional verbatim quote from the human's message when explicitly asked in chat to make this update.",
  },
  user_quote: {
    type: "string",
    description:
      "Alias for `user_directed_quote`: optional verbatim quote from the human's message when explicitly asked in chat.",
  },
  replaces_proposal_ids: {
    type: "array",
    items: { type: "string" },
    description:
      "Optional pending proposal IDs on the same target_node_id superseded by this combined draft; those pending drafts are retired automatically when staged.",
  },
  workspace_path: {
    type: "string",
    description:
      "Absolute WikiWiz workspace root override. Defaults to the calling agent's working directory.",
  },
};

const outputSchema: WikiWizJsonSchemaNode = {
  type: "object",
  properties: {
    proposalId: { type: "string" },
    status: { type: "string" },
    fingerprintSha256: { type: "string" },
    targetNodeId: { type: "string" },
    targetRelativePath: { type: "string" },
    routingTier: { type: "string", enum: ROUTING_TIERS },
    transcriptVerified: { type: "boolean" },
    changeId: { type: "string" },
    escalationNote: { type: "string" },
    supersededProposalIds: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["proposalId", "status", "fingerprintSha256", "targetNodeId", "targetRelativePath"],
  additionalProperties: false,
};

const SHA256_HEX = /^[0-9a-f]{64}$/i;

/**
 * Rejects paths that could escape the vault root or point outside `wiki/`. The staging store does
 * not sandbox paths (review tooling applies them), so the model-facing boundary must.
 */
function validateVaultRelativePath(raw: string): string {
  const normalized = raw.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw validationError(
      `${PROPOSALS_SUBMIT_TOOL_NAME}.target_relative_path must be vault-relative (received an absolute path: "${raw}")`,
    );
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw validationError(
      `${PROPOSALS_SUBMIT_TOOL_NAME}.target_relative_path must not contain empty, "." or ".." segments: "${raw}"`,
    );
  }
  return normalized;
}

function validateScopes(raw: readonly string[] | undefined): readonly ScopeSelector[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw.map((value) => {
    const parsed = parseScopeSelector(value);
    if (parsed === null) {
      throw validationError(
        `${PROPOSALS_SUBMIT_TOOL_NAME}.scopes: "${value}" is not a valid <namespace>:<pattern> scope selector`,
      );
    }
    return parsed.raw;
  });
}

function validateProvenanceRefs(
  raw: readonly Record<string, unknown>[] | undefined,
): readonly ProvenanceRef[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw.map((entry, index) => {
    const uri = entry.uri;
    const kind = entry.kind;
    const excerpt = entry.excerpt;
    if (typeof uri !== "string" || uri.trim().length === 0) {
      throw validationError(
        `${PROPOSALS_SUBMIT_TOOL_NAME}.provenance_refs[${index}].uri must be a non-empty string`,
      );
    }
    if (typeof kind !== "string" || !(PROVENANCE_REF_KINDS as readonly string[]).includes(kind)) {
      throw validationError(
        `${PROPOSALS_SUBMIT_TOOL_NAME}.provenance_refs[${index}].kind must be one of ${PROVENANCE_REF_KINDS.join(", ")}`,
      );
    }
    if (excerpt !== undefined && typeof excerpt !== "string") {
      throw validationError(
        `${PROPOSALS_SUBMIT_TOOL_NAME}.provenance_refs[${index}].excerpt must be a string when provided`,
      );
    }
    return {
      uri: uri.trim(),
      kind: kind as ProvenanceRefKind,
      ...(typeof excerpt === "string" ? { excerpt } : {}),
    };
  });
}

/**
 * Builds the locked `ProposalSubmission` from tool args plus the resolved caller identity.
 * Provenance always points at the calling DSH session unless the caller supplies receipts.
 */
export function buildProposalSubmission(
  args: ProposalsSubmitToolArgs,
  context: WikiWizToolCallContext,
): ProposalSubmission {
  const record = asArgsRecord(args, PROPOSALS_SUBMIT_TOOL_NAME);

  const operation = readRequiredEnum<ProposalOperation>(
    record,
    "operation",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.operation`,
    PROPOSAL_OPERATIONS,
  );
  const targetNodeId = readRequiredString(
    record,
    "target_node_id",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.target_node_id`,
  );
  const supersedesNodeIdRaw = readOptionalString(
    record,
    "supersedes_node_id",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.supersedes_node_id`,
  );
  if (operation === "supersede-node" && supersedesNodeIdRaw === undefined) {
    throw validationError(
      `${PROPOSALS_SUBMIT_TOOL_NAME}.supersedes_node_id is required when operation is "supersede-node"`,
    );
  }
  const candidateNodeType = readRequiredEnum<NodeType>(
    record,
    "candidate_node_type",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.candidate_node_type`,
    NODE_TYPES,
  );
  const candidateEpistemicStatus = readRequiredEnum<EpistemicStatus>(
    record,
    "candidate_epistemic_status",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.candidate_epistemic_status`,
    EPISTEMIC_STATUSES,
  );
  const targetRelativePath = validateVaultRelativePath(
    readRequiredString(
      record,
      "target_relative_path",
      `${PROPOSALS_SUBMIT_TOOL_NAME}.target_relative_path`,
    ),
  );
  const proposedMarkdown = readRequiredString(
    record,
    "proposed_markdown",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.proposed_markdown`,
  );
  const rationale = readRequiredString(
    record,
    "rationale",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.rationale`,
  );
  if (rationale.length > MAX_RATIONALE_CHARS) {
    throw validationError(
      `${PROPOSALS_SUBMIT_TOOL_NAME}.rationale must be <= ${MAX_RATIONALE_CHARS} characters`,
    );
  }
  const producerId =
    readOptionalString(record, "producer_id", `${PROPOSALS_SUBMIT_TOOL_NAME}.producer_id`) ??
    DEFAULT_PROPOSAL_PRODUCER_ID;
  const modelTier =
    readOptionalEnum<ProposalProducerTier>(
      record,
      "model_tier",
      `${PROPOSALS_SUBMIT_TOOL_NAME}.model_tier`,
      PROPOSAL_PRODUCER_TIERS,
    ) ?? DEFAULT_PROPOSAL_MODEL_TIER;
  const confidence = readOptionalNumber(
    record,
    "confidence",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.confidence`,
    0,
    1,
  );
  const scopes = validateScopes(
    readOptionalStringArray(record, "scopes", `${PROPOSALS_SUBMIT_TOOL_NAME}.scopes`),
  );
  const callerId = describeCaller(context);
  const suppliedProvenance = validateProvenanceRefs(
    readOptionalObjectArray(
      record,
      "provenance_refs",
      `${PROPOSALS_SUBMIT_TOOL_NAME}.provenance_refs`,
    ),
  );
  const provenanceRefs: readonly ProvenanceRef[] =
    suppliedProvenance !== undefined && suppliedProvenance.length > 0
      ? suppliedProvenance
      : [{ uri: callerId ?? "dsh-session:unidentified", kind: "dsh-session" }];
  const baseContentSha256 = readOptionalString(
    record,
    "base_content_sha256",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.base_content_sha256`,
  );
  if (baseContentSha256 !== undefined && !SHA256_HEX.test(baseContentSha256)) {
    throw validationError(
      `${PROPOSALS_SUBMIT_TOOL_NAME}.base_content_sha256 must be a 64-character hex SHA-256`,
    );
  }
  const summary = readOptionalString(record, "summary", `${PROPOSALS_SUBMIT_TOOL_NAME}.summary`);
  const implications = readOptionalStringArray(
    record,
    "implications",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.implications`,
  );
  const userDirectedQuote =
    readOptionalString(
      record,
      "user_directed_quote",
      `${PROPOSALS_SUBMIT_TOOL_NAME}.user_directed_quote`,
    ) ??
    readOptionalString(
      record,
      "user_quote",
      `${PROPOSALS_SUBMIT_TOOL_NAME}.user_quote`,
    );

  const replacesProposalIds = readOptionalStringArray(
    record,
    "replaces_proposal_ids",
    `${PROPOSALS_SUBMIT_TOOL_NAME}.replaces_proposal_ids`,
  );

  return {
    operation,
    targetNodeId,
    ...(supersedesNodeIdRaw !== undefined ? { supersedesNodeId: supersedesNodeIdRaw } : {}),
    candidateNodeType,
    candidateEpistemicStatus,
    targetRelativePath,
    ...(baseContentSha256 !== undefined ? { baseContentSha256 } : {}),
    proposedMarkdown,
    rationale,
    producerId,
    modelTier,
    ...(confidence !== undefined ? { confidence } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
    provenanceRefs,
    ...(summary !== undefined ? { summary } : {}),
    ...(implications !== undefined && implications.length > 0 ? { implications } : {}),
    ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
    ...(replacesProposalIds !== undefined && replacesProposalIds.length > 0
      ? { replacesProposalIds }
      : {}),
  };
}

function renderProposalResult(value: ProposalsSubmitToolOutput): string {
  const isAutoSaved = value.routingTier === "auto-saved";
  const header = isAutoSaved
    ? `# proposals_submit — auto-saved ${value.targetNodeId} (${value.changeId ?? value.proposalId})`
    : `# proposals_submit — staged proposal ${value.proposalId} (${value.status})`;
  const footer = isAutoSaved
    ? "Auto-saved directly (Tier 2): the node was saved directly to the vault " +
      "(and committed via background sync on Git-backed vaults) with 1-click Undo recorded in Recent changes."
    : value.escalationNote !== undefined
      ? `Staged in \`.wikiwiz/staging.sqlite\` for the human Ratification Inbox (${value.escalationNote}).`
      : "Staged in `.wikiwiz/staging.sqlite` for the human Ratification Inbox (D003). " +
        "The canonical `wiki/**/*.md` node is unchanged until a human accepts, edit-and-ratifies, or rejects this card.";
  const text = joinSections([
    header,
    [
      `- target node: ${value.targetNodeId}`,
      `- target path: ${value.targetRelativePath}`,
      `- fingerprint: ${value.fingerprintSha256}`,
      ...(value.changeId !== undefined ? [`- changeId: ${value.changeId}`] : []),
      ...(value.supersededProposalIds !== undefined && value.supersededProposalIds.length > 0
        ? [`- retired earlier drafts: ${value.supersededProposalIds.length}`]
        : []),
    ].join("\n"),
    footer,
  ]);
  const truncated = truncateForPruner(text, 8_000);
  assertWithinPrunerBudget(truncated.text, `${PROPOSALS_SUBMIT_TOOL_NAME} render`);
  return truncated.text;
}

export interface ApprovalAwareProposalsSubmitDependencies extends HostToolDependencies {
  readonly recentChangesStore?: RecentChangesStore;
  readonly resolveRecentChangesStore?: (workspacePath: string) => RecentChangesStore | undefined;
  readonly transcriptReader?: TranscriptVerificationReader;
  readonly approvalSettings?: ApprovalSettingsConfig;
}

/**
 * Creates the `proposals_submit` tool definition bound to the shared Host tool dependencies.
 */
export function createProposalsSubmitTool(deps: ApprovalAwareProposalsSubmitDependencies) {
  return defineWikiWizTool<ProposalsSubmitToolArgs, ProposalsSubmitToolOutput>({
    name: PROPOSALS_SUBMIT_TOOL_NAME,
    description:
      "Stage a WikiWiz Context Diff proposal in .wikiwiz/staging.sqlite for human ratification (D003), " +
      "or route eligible operational/verified-trap/user-directed updates through Tier 2 auto-save (D019). " +
      "Operations: create-node, patch-node, supersede-node, flag-needs-review, archive-node. " +
      "Never silently mutates core governance; humans ratify in the Inbox or Undo in Recent changes.",
    parameters,
    output: {
      schema: outputSchema,
      render(_args: ProposalsSubmitToolArgs, value: ProposalsSubmitToolOutput) {
        return renderTextBlocks(renderProposalResult(value));
      },
    },
    // Staging writes are ordered through SQLite; do not advertise concurrent safety.
    isConcurrencySafe: () => false,
    execute: async (args: ProposalsSubmitToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const submission = buildProposalSubmission(args, context);
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(
          asArgsRecord(args, PROPOSALS_SUBMIT_TOOL_NAME),
          "workspace_path",
          `${PROPOSALS_SUBMIT_TOOL_NAME}.workspace_path`,
        ),
      );
      assertNotAborted(context.signal);

      const transcriptVerification =
        submission.userDirectedQuote !== undefined
          ? await verifyTranscriptQuote({
              workspacePath,
              quote: submission.userDirectedQuote,
              ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
              ...(context.harness !== undefined ? { harness: context.harness } : {}),
              ...(deps.transcriptReader !== undefined
                ? { transcriptReader: deps.transcriptReader }
                : {}),
              ...(context.signal !== undefined ? { signal: context.signal } : {}),
            })
          : undefined;
      assertNotAborted(context.signal);

      const recentChangesStore =
        deps.recentChangesStore ?? deps.resolveRecentChangesStore?.(workspacePath);

      const runtime = deps.openRuntime(workspacePath);
      try {
        const result = submitProposal(
          runtime,
          { workspacePath, submission },
          context.signal,
          {
            ...(recentChangesStore !== undefined ? { recentChangesStore } : {}),
            ...(deps.approvalSettings !== undefined
              ? { approvalSettings: deps.approvalSettings }
              : {}),
            ...(context.harness !== undefined ? { harness: context.harness } : {}),
            ...(transcriptVerification !== undefined
              ? {
                  transcriptVerification: {
                    supported: transcriptVerification.supported,
                    verified: transcriptVerification.verified,
                  },
                }
              : {}),
            allowCaseInsensitivePathId: true,
          },
        );
        const prepared = runtime.prepare(context.signal);
        // `D015`: a turn that already staged or auto-saved a proposal is never nagged by `Stop`.
        stampCaptureCheckpoint({
          workspacePath,
          ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
          proposedNodeIds: [result.proposal.targetNodeId],
          workspaceId: prepared.snapshot.manifest.workspace.id,
        });
        return {
          proposalId: result.proposal.proposalId,
          status: result.proposal.status,
          fingerprintSha256: result.proposal.fingerprintSha256,
          targetNodeId: result.proposal.targetNodeId,
          targetRelativePath: result.proposal.targetRelativePath,
          ...(result.routingTier !== undefined ? { routingTier: result.routingTier } : {}),
          ...(result.transcriptVerified !== undefined
            ? { transcriptVerified: result.transcriptVerified }
            : {}),
          ...(result.changeId !== undefined ? { changeId: result.changeId } : {}),
          ...(result.escalationNote !== undefined
            ? { escalationNote: result.escalationNote }
            : {}),
          ...(result.supersededProposalIds !== undefined && result.supersededProposalIds.length > 0
            ? { supersededProposalIds: result.supersededProposalIds }
            : {}),
        };
      } finally {
        runtime.close();
      }
    },
  });
}
