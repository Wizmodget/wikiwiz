/**
 * `wikiwiz_capture` model-facing Host tool (`D007` / `WOS-46`).
 *
 * Records human design/product steering and runtime traps in real time, while a conversation is
 * still live, so nothing is stranded when the session is archived. Governance is delegated to
 * {@link captureKnowledge}, which is `D003`-safe by construction:
 *
 * 1. `target_node_id` -> a clean staged `patch-node` proposal (never a direct rewrite).
 * 2. Human-Ratified Zone candidate type -> a staged `create-node` proposal.
 * 3. Autonomous candidate type -> an `exploratory` note written into the working tree.
 *
 * The tool reads canonical `refs/heads/main` truth (`D001`) to resolve the target document and its
 * base SHA, then writes either to `.wikiwiz/staging.sqlite` or to the working-tree `wiki/` tree.
 */

import { isScopeSelector } from "@wikiwiz/core";
import type { ApprovalSettingsConfig, RecentChangesStore, ScopeSelector } from "@wikiwiz/core";

import { verifyTranscriptQuote } from "../approvals.js";
import type { TranscriptVerificationReader } from "../approvals.js";
import { defineWikiWizTool } from "./define-tool.js";
import type { WikiWizToolCallContext } from "../contracts.js";
import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS } from "../contracts.js";
import {
  WIKIWIZ_CAPTURE_KINDS,
  WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CAPTURE_TOOL_PARAMETERS,
} from "../contracts.js";
import type { WikiWizCaptureToolArgs, WikiWizCaptureToolOutput } from "../contracts.js";
import { captureKnowledge } from "../capture.js";
import { stampCaptureCheckpoint } from "../distill/stamp.js";
import { assertNotAborted, resolveToolWorkspacePath } from "../runtime.js";
import {
  asArgsRecord,
  readOptionalString,
  readOptionalStringArray,
  readRequiredEnum,
  readRequiredString,
} from "./args.js";
import { assertWithinPrunerBudget, renderTextBlocks, truncateForPruner } from "./format.js";
import type { HostToolDependencies } from "./index.js";

export interface ApprovalAwareCaptureToolDependencies extends HostToolDependencies {
  readonly recentChangesStore?: RecentChangesStore;
  readonly resolveRecentChangesStore?: (workspacePath: string) => RecentChangesStore | undefined;
  readonly transcriptReader?: TranscriptVerificationReader;
  readonly approvalSettings?: ApprovalSettingsConfig;
}

/** Tool name registered on the Host `ctx.tools` plane. */
export const WIKIWIZ_CAPTURE_TOOL_NAME = "wikiwiz_capture" as const;

function renderCaptureResult(value: WikiWizCaptureToolOutput): string {
  const tierLine =
    value.routingTier === "auto-saved"
      ? `Auto-saved directly (Tier 2${value.changeId ? `, changeId: \`${value.changeId}\`` : ""}) with 1-click Undo in Recent changes.`
      : value.outcome === "saved-exploratory-note"
        ? "Committed by the human: the note is `exploratory` working-tree content until they commit it."
        : "Nothing canonical changed yet; the human ratifies the staged proposal.";
  const lines = [
    `# wikiwiz_capture: ${value.outcome}`,
    value.summaryLine,
    `- node: \`${value.nodeId}\` (${value.relativePath})`,
    `- kind: ${value.kind} · status: ${value.status}`,
    value.proposalId === undefined
      ? undefined
      : `- proposal: \`${value.proposalId}\` (human certifies it in the Ratification Inbox)`,
    value.escalationNote === undefined ? undefined : `- note: ${value.escalationNote}`,
    tierLine,
  ];
  return truncateForPruner(
    lines.filter((line): line is string => line !== undefined).join("\n"),
    WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
  ).text;
}

/**
 * Creates the `wikiwiz_capture` tool definition bound to the shared Host tool dependencies.
 */
export function createWikiWizCaptureTool(deps: ApprovalAwareCaptureToolDependencies) {
  return defineWikiWizTool<WikiWizCaptureToolArgs, WikiWizCaptureToolOutput>({
    name: WIKIWIZ_CAPTURE_TOOL_NAME,
    description:
      "Record live human steering, design insight, research, or a runtime trap. " +
      "Pass `target_node_id` to propose a patch-node update on an existing document; pass " +
      "`user_directed_quote` with a verbatim human quote when explicitly asked in chat to record " +
      "an update; omit `target_node_id` to save an exploratory working note.",
    parameters: WIKIWIZ_CAPTURE_TOOL_PARAMETERS,
    output: {
      schema: WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA,
      render: (_args: WikiWizCaptureToolArgs, value: WikiWizCaptureToolOutput) =>
        renderTextBlocks(renderCaptureResult(value)),
    },
    execute: async (args: WikiWizCaptureToolArgs, context: WikiWizToolCallContext) => {
      assertNotAborted(context.signal);
      const record = asArgsRecord(args, WIKIWIZ_CAPTURE_TOOL_NAME);
      const title = readRequiredString(record, "title", `${WIKIWIZ_CAPTURE_TOOL_NAME}.title`);
      const summary = readRequiredString(record, "summary", `${WIKIWIZ_CAPTURE_TOOL_NAME}.summary`);
      const kind = readRequiredEnum(
        record,
        "kind",
        `${WIKIWIZ_CAPTURE_TOOL_NAME}.kind`,
        WIKIWIZ_CAPTURE_KINDS,
      );
      const scopes = readOptionalStringArray(
        record,
        "scopes",
        `${WIKIWIZ_CAPTURE_TOOL_NAME}.scopes`,
      );
      const targetNodeId = readOptionalString(
        record,
        "target_node_id",
        `${WIKIWIZ_CAPTURE_TOOL_NAME}.target_node_id`,
      );
      const userDirectedQuote =
        readOptionalString(
          record,
          "user_directed_quote",
          `${WIKIWIZ_CAPTURE_TOOL_NAME}.user_directed_quote`,
        ) ??
        readOptionalString(
          record,
          "user_quote",
          `${WIKIWIZ_CAPTURE_TOOL_NAME}.user_quote`,
        );
      const workspacePath = await resolveToolWorkspacePath(
        context,
        readOptionalString(record, "workspace_path", `${WIKIWIZ_CAPTURE_TOOL_NAME}.workspace_path`),
      );
      assertNotAborted(context.signal);

      const transcriptVerification =
        userDirectedQuote !== undefined
          ? await verifyTranscriptQuote({
              workspacePath,
              quote: userDirectedQuote,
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
        const captureScopes: readonly ScopeSelector[] = (scopes ?? []).filter(
          (value): value is ScopeSelector => isScopeSelector(value),
        );
        const output = captureKnowledge(
          runtime,
          {
            title,
            summary,
            kind,
            ...(captureScopes.length > 0 ? { scopes: captureScopes } : {}),
            ...(targetNodeId !== undefined ? { targetNodeId } : {}),
            ...(userDirectedQuote !== undefined ? { userDirectedQuote } : {}),
            producerId: context.producerId?.trim() || "wikiwiz_capture",
            modelTier: context.modelTier ?? "economy",
          },
          context.signal,
          undefined,
          undefined,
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
          },
        );
        assertWithinPrunerBudget(
          renderCaptureResult(output),
          `${WIKIWIZ_CAPTURE_TOOL_NAME} render`,
        );
        // `D015`: a turn that already captured is never nagged by the `Stop` hook for this tree.
        stampCaptureCheckpoint({
          workspacePath,
          ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
          ...(output.outcome === "staged-proposal"
            ? { proposedNodeIds: [output.nodeId] }
            : { capturedNodeIds: [output.nodeId] }),
          workspaceId: output.workspaceId,
        });
        return output;
      } finally {
        runtime.close();
      }
    },
  });
}
