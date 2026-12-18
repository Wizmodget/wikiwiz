/**
 * Locked LLM Prompt Templates, Output Parsers & Auto-Context Spec (`D013`, `WOS-89`).
 *
 * Every prompt in this module is host-neutral: `search.askCited`, `prose.simplify`, the Harvester
 * candidate filter, onboarding starter packs, the Turn-1 Tripwire Map, and the session-distillation
 * instructions are the same bytes for DSH, MCP, Code-OSS, and the CLI. `WOS-87` moved the single
 * implementation to `@wikiwiz/runtime/prompts.ts`.
 *
 * This module keeps the `wikiwiz-dsh-plugin/contracts/host-prompts` specifier stable, and
 * re-exports the three LLM plumbing types that `WOS-86` relocated into
 * `@wikiwiz/runtime/contracts` (`BuiltLlmPrompt`, `GuardedGitBashAction`,
 * `PreExecuteGuardrailPreview`) so their historical import path keeps resolving.
 *
 * Browser-bundle invariant: 100% pure TypeScript with zero `node:*` imports.
 */

export * from "@wikiwiz/runtime/prompts.js";

export type {
  BuiltLlmPrompt,
  GuardedGitBashAction,
  PreExecuteGuardrailPreview,
} from "@wikiwiz/runtime/contracts";
export { detectGuardedGitBashAction } from "@wikiwiz/runtime/contracts";
