/**
 * `context_compile` model-facing Host tool (`WOS-5`, `arch-dsh-plugin-contracts` §2.1).
 *
 * Turn-1 entrypoint for every WizOS session: resolves the calling workspace (explicit
 * `workspace_path`, else the agent's DSH `workingDirectory`), reads canonical truth from
 * `refs/heads/main` (`D001`, `HOST_TOOL_READ_MODE`), runs the deterministic 4-stage Context
 * Compiler, and returns a pruner-safe pack summary plus the rendered prompt Markdown.
 *
 * Read-only: safe to run concurrently with other tools; never mutates the vault (`D003`).
 */

import { defineWikiWizTool } from "./define-tool.js";
import type {
  WikiWizAuthorParameterMap,
  WikiWizJsonSchemaNode,
  WikiWizToolCallContext,
} from "../contracts.js";
import { WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS } from "../contracts.js";
import {
  AUDIENCE_POSTURE_VALUES,
  DELIVERY_STATES,
  isDeliveryState,
  parseScopeSelector,
} from "../contracts.js";
import type {
  AudiencePosture,
  ContextCompileRequest,
  ContextCompileToolArgs,
  ContextCompileToolOutput,
  DeliveryState,
  ScopeSelector,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { assertNotAborted, describeCaller, resolveToolWorkspacePath } from "../runtime.js";
import {
  asArgsRecord,
  readOptionalBoolean,
  readOptionalEnum,
  readOptionalInteger,
  readOptionalString,
  readOptionalStringArray,
  readRequiredStringArray,
} from "./args.js";
import {
  assertWithinPrunerBudget,
  bulletList,
  joinSections,
  renderTextBlocks,
  truncateForPruner,
} from "./format.js";
import type { HostToolDependencies } from "./index.js";

/** Tool name registered on the Host `ctx.tools` plane. */
export const CONTEXT_COMPILE_TOOL_NAME = "context_compile" as const;

/** Upper bound accepted for an explicit `token_budget` (defensive only; the compiler clamps). */
const MAX_TOKEN_BUDGET = 1_000_000;

const parameters: WikiWizAuthorParameterMap = {
  scopes: {
    type: "array",
    items: { type: "string" },
    description:
      'One or more task scope selectors to compile for, e.g. ["path:packages/core/**", "domain:context", "surface:dsh-web-gui"].',
    required: true,
  },
  audience_posture: {
    type: "string",
    enum: AUDIENCE_POSTURE_VALUES,
    description:
      'Caller posture: "builder" (default), "critic", or "external-claims" (locks delivery to shipped).',
  },
  token_budget: {
    type: "integer",
    description: "Positive maximum tokens across tombstones, sections, and node entries (defaults to 6000).",
  },
  query_text: {
    type: "string",
    description: "Optional natural-language task summary used for Stage 4 FTS5 semantic margin fill.",
  },
  allowed_deliveries: {
    type: "array",
    items: { type: "string", enum: DELIVERY_STATES },
    description: 'Optional delivery filter, e.g. ["shipped", "in-progress"].',
  },
  include_exploratory: {
    type: "boolean",
    description:
      "Whether Stage 4 may include isolated exploratory notes (defaults per posture; false under external-claims).",
  },
  max_causal_hops: {
    type: "integer",
    enum: [1, 2],
    description: "Causal upstream hop limit for Stage 3 (1 or 2; defaults to 2).",
  },
  work_ref: {
    type: "string",
    description: 'Optional Execution Seam work reference, e.g. "tracker://PROJ-42".',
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
    workspaceId: { type: "string" },
    sourceRef: { type: "string" },
    commitSha: { oneOf: [{ type: "string" }, { type: "null" }] },
    audiencePosture: { type: "string", enum: AUDIENCE_POSTURE_VALUES },
    tokensUsed: { type: "integer" },
    tokenBudget: { type: "integer" },
    governingHitCount: { type: "integer" },
    contextMiss: { type: "boolean" },
    includedNodeIds: { type: "array", items: { type: "string" } },
    tombstoneLines: { type: "array", items: { type: "string" } },
    renderedMarkdown: { type: "string" },
    truncatedForPruner: { type: "boolean" },
  },
  required: [
    "workspaceId",
    "sourceRef",
    "commitSha",
    "audiencePosture",
    "tokensUsed",
    "tokenBudget",
    "governingHitCount",
    "contextMiss",
    "includedNodeIds",
    "tombstoneLines",
    "renderedMarkdown",
    "truncatedForPruner",
  ],
  additionalProperties: false,
};

function validateScopeSelectors(rawScopes: readonly string[]): readonly ScopeSelector[] {
  return rawScopes.map((raw) => {
    const parsed = parseScopeSelector(raw);
    if (parsed === null) {
      throw validationError(
        `context_compile.scopes: "${raw}" is not a valid <namespace>:<pattern> scope selector (expected one of path:, gate:, domain:, surface:, channel:, persona:)`,
      );
    }
    return parsed.raw;
  });
}

function validateDeliveries(raw: readonly string[] | undefined): readonly DeliveryState[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw.map((value) => {
    if (!isDeliveryState(value)) {
      throw validationError(
        `context_compile.allowed_deliveries: "${value}" is not a canonical delivery state (${DELIVERY_STATES.join(", ")})`,
      );
    }
    return value;
  });
}

/** Builds the locked `ContextCompileRequest` from tool args plus the resolved caller identity. */
export function buildContextCompileRequest(
  args: ContextCompileToolArgs,
  context: WikiWizToolCallContext,
): ContextCompileRequest {
  const record = asArgsRecord(args, CONTEXT_COMPILE_TOOL_NAME);
  const scopes = validateScopeSelectors(
    readRequiredStringArray(record, "scopes", "context_compile.scopes", { minItems: 1 }),
  );
  const audiencePosture = readOptionalEnum(
    record,
    "audience_posture",
    "context_compile.audience_posture",
    AUDIENCE_POSTURE_VALUES,
  );
  const tokenBudget = readOptionalInteger(
    record,
    "token_budget",
    "context_compile.token_budget",
    1,
    MAX_TOKEN_BUDGET,
  );
  const queryText = readOptionalString(record, "query_text", "context_compile.query_text");
  const allowedDeliveries = validateDeliveries(
    readOptionalStringArray(record, "allowed_deliveries", "context_compile.allowed_deliveries"),
  );
  const includeExploratoryRaw = readOptionalBoolean(
    record,
    "include_exploratory",
    "context_compile.include_exploratory",
  );
  const maxCausalHops = readOptionalInteger(
    record,
    "max_causal_hops",
    "context_compile.max_causal_hops",
    1,
    2,
  ) as 1 | 2 | undefined;
  const workRef = readOptionalString(record, "work_ref", "context_compile.work_ref");
  const callerId = describeCaller(context);

  return {
    scopes,
    ...(audiencePosture !== undefined ? { audiencePosture } : {}),
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    ...(queryText !== undefined ? { queryText } : {}),
    ...(allowedDeliveries !== undefined ? { allowedDeliveries } : {}),
    ...(includeExploratoryRaw !== undefined ? { includeExploratory: includeExploratoryRaw } : {}),
    ...(maxCausalHops !== undefined ? { maxCausalHops } : {}),
    ...(workRef !== undefined ? { workRef } : {}),
    ...(callerId !== null ? { callerId } : {}),
  };
}

const SUPERSESSION_TOMBSTONES_HEADING = /^##\s+Supersession tombstones\b/im;

function renderCompileResult(value: ContextCompileToolOutput): string {
  const commit = value.commitSha === null ? "" : `@${value.commitSha.slice(0, 12)}`;
  const hasTombstonesHeading = SUPERSESSION_TOMBSTONES_HEADING.test(value.renderedMarkdown);
  const body = joinSections([
    `# WikiWiz context pack — ${value.workspaceId}`,
    `source: ${value.sourceRef}${commit} · posture: ${value.audiencePosture} · tokens: ${value.tokensUsed}/${value.tokenBudget} · nodes: ${value.includedNodeIds.length} · direct governing hits: ${value.governingHitCount} · context miss: ${value.contextMiss ? "yes" : "no"}`,
    value.truncatedForPruner
      ? "note: rendered markdown was truncated to stay below the DSH tool-result pruner ceiling."
      : undefined,
    value.tombstoneLines.length > 0 && !hasTombstonesHeading
      ? `## Supersession tombstones\n${bulletList(value.tombstoneLines)}`
      : undefined,
    value.renderedMarkdown.length > 0
      ? value.renderedMarkdown
      : "_The compiler produced no rendered Markdown for these scopes._",
  ]);

  const { text } = truncateForPruner(body, WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS);
  assertWithinPrunerBudget(text, `${CONTEXT_COMPILE_TOOL_NAME} render`);
  return text;
}

/**
 * Creates the `context_compile` tool definition bound to the shared Host tool dependencies.
 */
export function createContextCompileTool(deps: HostToolDependencies) {
  const tool = defineWikiWizTool<ContextCompileToolArgs, ContextCompileToolOutput>({
    name: CONTEXT_COMPILE_TOOL_NAME,
    description:
      "Compile a scoped, budget-bounded WikiWiz context pack from canonical refs/heads/main truth. " +
      "Call this on Turn 1 with the task's path:/domain:/surface: scopes before planning or editing. " +
      "Returns governing guardrails, causal lineage, supersession tombstones, and a rendered Markdown prompt.",
    parameters,
    output: {
      schema: outputSchema,
      render(_args: ContextCompileToolArgs, value: ContextCompileToolOutput) {
        return renderTextBlocks(renderCompileResult(value));
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, context) => {
      assertNotAborted(context.signal);
      const request = buildContextCompileRequest(args, context);
      const workspacePath = await resolveToolWorkspacePath(context, args.workspace_path);
      assertNotAborted(context.signal);

      const runtime = deps.openRuntime(workspacePath);
      try {
        const prepared = runtime.compile(request, context.signal);
        assertNotAborted(context.signal);
        const { pack } = prepared;
        const rendered = truncateForPruner(
          pack.renderedMarkdown,
          WIKIWIZ_DEFAULT_TOOL_RENDER_MAX_CHARS,
        );
        return {
          workspaceId: pack.workspaceId,
          sourceRef: pack.sourceRef,
          commitSha: pack.commitSha,
          audiencePosture: pack.audiencePosture,
          tokensUsed: pack.budget.tokensUsed,
          tokenBudget: pack.budget.tokenBudget,
          governingHitCount: pack.diagnostics.governingHitCount,
          contextMiss: pack.diagnostics.contextMiss,
          includedNodeIds: [...pack.entries.map((entry) => entry.nodeId), ...pack.workspaceMap.map((entry) => entry.nodeId)],
          tombstoneLines: pack.tombstones.map((tombstone) => tombstone.line),
          renderedMarkdown: rendered.text,
          truncatedForPruner: rendered.truncated,
        };
      } finally {
        runtime.close();
      }
    },
  });
  return tool;
}
