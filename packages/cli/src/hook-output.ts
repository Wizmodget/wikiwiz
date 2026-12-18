/**
 * Harness-specific `PreToolUse` output contracts for `wikiwiz hook pre-tool-use` (`WOS-92`).
 *
 * Each external harness decides what a hook's bytes *mean* differently, so this module is the one
 * place that knows the wire conventions documented by Claude Code, Cursor, Codex, and Google
 * Antigravity. Everything above it (`hook.ts`, the runtime guardrail engine) stays harness-neutral
 * (`D013`).
 *
 * Two rules keep the bridge safe:
 *
 * 1. **Allow delegates to the harness's default permission policy.** Claude Code, Cursor, and Codex
 *    treat exit `0` + empty `stdout` as "no objection" (emitting `"allow"` there would bypass user
 *    prompts). Google Antigravity strictly requires a `decision` on `PreToolHookResult`: `"allow"`
 *    delegates to the next hook or default user policy (whereas `"auto_approve"` bypasses prompts),
 *    and omitting `decision` (`{}`) causes Antigravity to hard-deny the tool call with an empty
 *    reason.
 * 2. **Deny always carries the reason on `stderr`.** A harness that only reads the exit code still
 *    surfaces the exact `wikiwiz_check(...)` call the agent must run, and the JSON payloads repeat it
 *    so a model sees it inline.
 */

import type { PreToolGuardrailDecision } from "@wikiwiz/runtime/contracts.js";

import type { HookHarnessOption } from "./args.js";

/** Harnesses whose `PreToolUse` output contract the CLI implements. */
export const HOOK_OUTPUT_HARNESSES = [
  "claude-code",
  "cursor",
  "codex",
  "antigravity",
  "grok-build",
  "vscode",
  "windsurf",
  "kiro",
  "cline",
] as const;

export type HookOutputHarness = (typeof HOOK_OUTPUT_HARNESSES)[number];

/** Denial inputs shared by every harness formatter. */
export interface HookDenialInput {
  readonly harness: HookOutputHarness;
  readonly decision: Extract<PreToolGuardrailDecision, { readonly kind: "deny" }>;
  readonly exitCodeOnDeny: boolean;
}

/** Bytes and exit code one denial emits. */
export interface HookDenialOutput {
  /** JSON block payload for harnesses that read one; empty when the exit code carries the block. */
  readonly stdout: string;
  /** Human/model-readable reason naming the exact `wikiwiz_check` call to run. */
  readonly stderr: string;
  /** `0` for JSON-deny harnesses, `2` for the exit-code convention. */
  readonly exitCode: number;
}

/** Maximum length of Cursor's short `user_message` (the full reason goes to `agent_message`). */
const CURSOR_USER_MESSAGE_MAX_CHARS = 280 as const;

function firstString(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Detects the emitting harness from its `PreToolUse` payload shape.
 *
 * Claude Code, Cursor, and Codex all share the snake_case envelope (`tool_name` + `tool_input`), so
 * the distinction is made on their identifying fields: Cursor sends `conversation_id` /
 * `workspace_roots`, Claude Code sends `session_id` / `transcript_path`. Antigravity is the
 * camelCase `toolName` + `arguments` shape. Anything unrecognized defaults to the Claude Code JSON
 * contract, which is inert for a harness that ignores it (the `stderr` reason still lands).
 */
export function inferHookOutputHarness(
  payload: Readonly<Record<string, unknown>>,
): HookOutputHarness {
  if (
    typeof payload["agent_action_name"] === "string" ||
    (typeof payload["tool_info"] === "object" && payload["tool_info"] !== null)
  ) {
    return "windsurf";
  }
  if (
    typeof payload["clineVersion"] === "string" ||
    (typeof payload["tool_call"] === "object" && payload["tool_call"] !== null) ||
    (typeof payload["preToolUse"] === "object" && payload["preToolUse"] !== null) ||
    (typeof payload["postToolUse"] === "object" && payload["postToolUse"] !== null) ||
    Array.isArray(payload["workspaceRoots"])
  ) {
    return "cline";
  }
  const hasSnakeEnvelope =
    payload["tool_name"] !== undefined ||
    payload["tool_input"] !== undefined ||
    payload["hook_event_name"] !== undefined;
  if (
    !hasSnakeEnvelope &&
    (typeof payload["toolCall"] === "object" ||
      typeof payload["hookEventName"] === "string" ||
      Array.isArray(payload["workspacePaths"]) ||
      (firstString(payload, ["toolName"]) !== undefined && payload["arguments"] !== undefined))
  ) {
    return "antigravity";
  }
  if (
    payload["conversation_id"] !== undefined ||
    payload["generation_id"] !== undefined ||
    payload["workspace_roots"] !== undefined
  ) {
    return "cursor";
  }
  if (payload["thread_id"] !== undefined || payload["turn_id"] !== undefined) {
    return "codex";
  }
  return "claude-code";
}

/**
 * Resolves the output contract: an explicit `--harness` wins, otherwise the payload shape decides.
 *
 * `auto` exists because a single hook command line is usually wired into several harnesses.
 */
export function resolveHookOutputHarness(input: {
  readonly explicit: HookHarnessOption;
  readonly payload: Readonly<Record<string, unknown>>;
}): HookOutputHarness {
  if (input.explicit !== "auto") {
    return input.explicit;
  }
  return inferHookOutputHarness(input.payload);
}

/** Truncates a multi-line denial reason to a single short sentence for user-facing prose. */
function toShortUserMessage(reason: string): string {
  const firstLine = reason.split("\n", 1)[0]?.trim() ?? reason.trim();
  if (firstLine.length <= CURSOR_USER_MESSAGE_MAX_CHARS) {
    return firstLine;
  }
  return `${firstLine.slice(0, CURSOR_USER_MESSAGE_MAX_CHARS - 3).trimEnd()}...`;
}

/**
 * Formats one runtime denial for the resolved harness.
 *
 * `--exit-code-on-deny` forces the exit-code convention for every harness (`2` + `stderr`), which is
 * what a wrapper that only inspects `$?` needs; otherwise each harness gets its native shape.
 */
export function formatHookDenial(input: HookDenialInput): HookDenialOutput {
  const { harness, decision, exitCodeOnDeny } = input;
  const reason = decision.reason;
  const stderr = `${reason}\n`;

  if (exitCodeOnDeny) {
    return { stdout: "", stderr, exitCode: 2 };
  }
  if (harness === "claude-code" || harness === "vscode") {
    const payload = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    };
    return { stdout: `${JSON.stringify(payload)}\n`, stderr, exitCode: 0 };
  }
  if (harness === "cursor") {
    const payload = {
      permission: "deny",
      user_message: toShortUserMessage(reason),
      agent_message: reason,
    };
    return { stdout: `${JSON.stringify(payload)}\n`, stderr, exitCode: 0 };
  }
  if (harness === "antigravity") {
    // Antigravity 2.0 / CLI / IDE parses `PreToolHookResult` protojson on `stdout` and treats a
    // non-zero exit code in user/workspace `hooks.json` as a hook execution failure (fail-open).
    const payload = {
      decision: "deny",
      reason,
    };
    return { stdout: `${JSON.stringify(payload)}\n`, stderr, exitCode: 0 };
  }
  if (harness === "grok-build") {
    // Grok Build reads top-level `{"decision":"deny","reason":...}` and also treats exit code `2`
    // as an explicit block (never fail-open). Emitting both ensures strict blocking across versions.
    const payload = {
      decision: "deny",
      reason,
    };
    return { stdout: `${JSON.stringify(payload)}\n`, stderr, exitCode: 2 };
  }
  if (harness === "cline") {
    // Cline v3.36+ reads `{"cancel":true,"errorMessage":...}` on stdout with exit code 0.
    const payload = {
      cancel: true,
      errorMessage: reason,
    };
    return { stdout: `${JSON.stringify(payload)}\n`, stderr, exitCode: 0 };
  }
  // Codex, Windsurf Cascade, and AWS Kiro all block `PreToolUse` on exit code `2` + `stderr`.
  return { stdout: "", stderr, exitCode: 2 };
}

/**
 * Formats one runtime allow for the resolved harness.
 *
 * Claude Code / Cursor / Codex / Grok Build / VS Code / Windsurf / Kiro treat empty `stdout` +
 * exit `0` as "no objection" without overriding user permission prompts. Antigravity requires
 * `{"decision":"allow"}`, and Cline requires `{"cancel":false}`.
 */
export function formatHookAllow(harness: HookOutputHarness): string {
  if (harness === "antigravity") {
    return '{"decision":"allow"}\n';
  }
  if (harness === "cline") {
    return '{"cancel":false}\n';
  }
  return "";
}

/* -------------------------------------------------------------------------------------------- */
/* `SessionStart` / `PostToolUse` / `Stop` contracts (`D015`)                                    */
/* -------------------------------------------------------------------------------------------- */

/**
 * Formats the `SessionStart` context-injection payload each harness accepts (`D015`).
 *
 * `D015` moved the Turn-1 Tripwire Map off `agent/pre-step` and onto `SessionStart`, so an external
 * harness must receive the same `<= 250`-token map a DSH session gets. Every host names that channel
 * differently:
 *
 * - **Antigravity** parses `SessionStartHookResult` protojson and injects trajectory steps: the only
 *   supported carrier is `injectSteps[].systemMessage.systemMessage` (verified against the live
 *   Antigravity 2.0 hooks reference).
 * - **Claude Code & Codex** both read `hookSpecificOutput.additionalContext` and require the
 *   `hookEventName` discriminator on that envelope.
 * - **Cursor** reads a flat snake_case `additional_context` string (no `hookEventName`).
 *
 * The injected text is Markdown prose, never JSON (`WOS-56`), and never contains a document body.
 */
export function formatHookSessionStartContext(
  harness: HookOutputHarness,
  markdown: string,
): string {
  if (harness === "antigravity") {
    return `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: markdown } }] })}\n`;
  }
  if (harness === "cursor") {
    return `${JSON.stringify({ additional_context: markdown })}\n`;
  }
  return `${JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: markdown },
  })}\n`;
}

/**
 * Formats the `PostToolUse` acknowledgement.
 *
 * Every supported harness documents an empty JSON object as the whole output contract for this
 * event, and none of them acts on `PostToolUse` stub content. `{}` is emitted (rather than silence)
 * so a harness that requires parseable JSON on `stdout` never sees a malformed frame.
 */
export function formatHookPostToolUseAck(harness?: HookOutputHarness): string {
  if (harness === "cline") {
    return '{"cancel":false}\n';
  }
  return "{}\n";
}

/** One `Stop` outcome to render: allow the turn to end, or continue it exactly once. */
export type HookStopOutcome =
  | { readonly kind: "allow" }
  | { readonly kind: "continue"; readonly reason: string };

/**
 * Formats one `Stop` decision for the resolved harness (`D015`).
 *
 * `D015` allows **at most one** continuation per turn; the evaluator decides, this formatter only
 * translates. Antigravity and Cursor each define their own continuation vocabulary — Antigravity
 * re-enters the execution loop on `{"decision":"continue"}` with the reason injected as a system
 * message, while Cursor auto-submits the `followup_message` as the next user turn. Claude Code and
 * Codex both use the `{"decision":"block","reason":...}` shape. An allow is `{}` everywhere.
 */
export function formatHookStopOutcome(
  harness: HookOutputHarness,
  outcome: HookStopOutcome,
): string {
  if (outcome.kind === "allow") {
    return "{}\n";
  }
  const reason = outcome.reason;
  if (harness === "antigravity") {
    return `${JSON.stringify({ decision: "continue", reason })}\n`;
  }
  if (harness === "cursor") {
    return `${JSON.stringify({ followup_message: reason })}\n`;
  }
  return `${JSON.stringify({ decision: "block", reason })}\n`;
}
