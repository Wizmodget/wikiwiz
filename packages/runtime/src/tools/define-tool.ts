/**
 * Host-neutral tool factory for the seven canonical pull-first tools (`D007`, `D013`).
 *
 * Each harness (DSH `ctx.tools`, a stdio MCP server, a Code-OSS extension) registers the same
 * `WikiWizToolDefinition` object; only the adapter that *publishes* it differs. Keeping one factory
 * here guarantees the compiled JSON Schema, the rendered Markdown, and the pruner budget are
 * produced by exactly one implementation, so a model sees identical tool behavior everywhere.
 *
 * The authoring shape intentionally mirrors the ergonomics every harness already offers
 * (`parameters` + `output: { schema, render }` + `execute`), while the produced definition carries
 * the locked `inputSchema` / `outputSchema` / `renderResult` fields and a fully-rendered
 * {@link WikiWizToolResult}.
 */

import type {
  WikiWizAuthorParameterMap,
  WikiWizJsonSchemaNode,
  WikiWizToolCallContext,
  WikiWizToolDefinition,
  WikiWizToolResult,
  WikiWizToolTextBlock,
} from "../contracts.js";
import {
  WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS,
  assertSupportedWikiWizJsonSchema,
  compileWikiWizParameterMap,
  measureToolPrunerBudget,
} from "../contracts.js";

/** Output half of a tool definition: the result schema plus its pruner-safe Markdown render. */
export interface WikiWizToolOutputSpec<TArgs, TValue> {
  readonly schema: WikiWizJsonSchemaNode;
  render(args: TArgs, value: TValue): readonly WikiWizToolTextBlock[];
}

/** Options accepted by {@link defineWikiWizTool}. */
export interface DefineWikiWizToolOptions<
  TArgs = Record<string, unknown>,
  TValue = unknown,
> {
  readonly name: string;
  readonly description: string;
  /** Author-friendly parameter map (compiled to JSON Schema) or an already-compiled object schema. */
  readonly parameters: WikiWizAuthorParameterMap | WikiWizJsonSchemaNode;
  readonly output: WikiWizToolOutputSpec<TArgs, TValue>;
  readonly readOnlyHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly timeoutMs?: number;
  isConcurrencySafe?(args: TArgs): boolean;
  execute(
    args: TArgs,
    context: WikiWizToolCallContext,
  ): Promise<TValue> | TValue;
}

function isRawObjectJsonSchema(
  input: WikiWizAuthorParameterMap | WikiWizJsonSchemaNode,
): input is WikiWizJsonSchemaNode {
  return (
    "type" in input &&
    (input as WikiWizJsonSchemaNode).type === "object" &&
    ("properties" in input || "additionalProperties" in input)
  );
}

/**
 * Compiles one tool authoring spec into a locked {@link WikiWizToolDefinition}.
 *
 * Validation is eager (and therefore cheap to catch in tests): a malformed parameter map or an
 * unsupported JSON Schema keyword throws at definition time instead of at first model call.
 */
export function defineWikiWizTool<TArgs = Record<string, unknown>, TValue = unknown>(
  options: DefineWikiWizToolOptions<TArgs, TValue>,
): WikiWizToolDefinition<TArgs, TValue> {
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  ) {
    throw new Error(
      `defineWikiWizTool(${options.name}): timeoutMs must be a positive finite number`,
    );
  }

  const inputSchema = isRawObjectJsonSchema(options.parameters)
    ? options.parameters
    : compileWikiWizParameterMap(options.parameters);

  assertSupportedWikiWizJsonSchema(inputSchema, `${options.name}.parameters`);
  assertSupportedWikiWizJsonSchema(options.output.schema, `${options.name}.output.schema`);

  return {
    name: options.name as WikiWizToolDefinition<TArgs, TValue>["name"],
    description: options.description,
    inputSchema,
    outputSchema: options.output.schema,
    ...(options.readOnlyHint !== undefined ? { readOnlyHint: options.readOnlyHint } : {}),
    ...(options.idempotentHint !== undefined ? { idempotentHint: options.idempotentHint } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.isConcurrencySafe !== undefined
      ? { isConcurrencySafe: options.isConcurrencySafe }
      : {}),
    renderResult(args: TArgs, value: TValue): readonly WikiWizToolTextBlock[] {
      return options.output.render(args, value);
    },
    async execute(
      args: TArgs,
      context: WikiWizToolCallContext,
    ): Promise<WikiWizToolResult<TValue>> {
      const value = await options.execute(args, context);
      const content = options.output.render(args, value);
      const renderedMarkdown = content.map((block) => block.text).join("\n\n");
      return {
        value,
        content,
        renderedMarkdown,
        prunerBudget: measureToolPrunerBudget(renderedMarkdown),
      };
    },
  };
}

/** The locked tool-output pruner ceiling every render must stay below (`D007`). */
export const WIKIWIZ_TOOL_RENDER_CEILING_CHARS = WIKIWIZ_TOOL_PRUNER_THRESHOLD_CHARS;
