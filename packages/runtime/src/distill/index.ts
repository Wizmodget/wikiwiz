/**
 * Host-neutral distillation barrel (`D015`, `WOS-100`).
 *
 * Two capture engines, one shared foundation:
 * - the transcript distiller (`createHostNeutralSessionDistiller`) …
 * - the offline `Stop` / `PostToolUse` / `SessionStart` hook evaluators …
 * - both persisting through the same SQLite `SessionCaptureCheckpoint`, …
 * - both able to run against an opt-in BYOK / local-Ollama adapter that makes no network call until
 *   a human enables it (`D014`).
 */

export * from "./checkpoint.js";
export * from "./distiller.js";
export * from "./llm-adapter.js";
export * from "./post-tool-use.js";
export * from "./session-start.js";
export * from "./stamp.js";
export * from "./stop-hook.js";
