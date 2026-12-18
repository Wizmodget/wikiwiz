/**
 * Multi-harness transcript adapter barrel (`D015`, `WOS-99`).
 *
 * Exposes the locked `SessionTranscriptAdapter` implementations plus the composite
 * `SessionTrajectorySourceContract` that `DailyHarvester` and the Sweeper consume by default.
 */

export * from "./common.js";
export * from "./dsh.js";
export * from "./antigravity.js";
export * from "./claude-code.js";
export * from "./codex.js";
export * from "./cursor.js";
export * from "./composite.js";
