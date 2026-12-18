/**
 * Harvester barrel (`WOS-18`): Speed 1 Daily `Economy` Receipt & Session Harvester.
 *
 * Exposes the four locked-contract implementations plus their deterministic primitives:
 * - `./zstd-frames.js` — multi-frame Zstandard boundary scanner (`landmine-dsh-session-jsonl-
 *   concatenated-zstd-frames`).
 * - `./trajectory-source.js` — `SessionTrajectorySourceContract` over `session.v4.jsonl.zstd`.
 * - `./adapters/*` — per-harness `SessionTranscriptAdapter`s (DSH, Antigravity, Claude Code,
 *   Codex) plus `CompositeSessionTrajectorySource` (`D015`, `WOS-99`).
 * - `./git-commit-source.js` — `GitCommitHarvestSourceContract` over canonical Git commits.
 * - `./synthesizer.js` — `HarvesterSynthesizerContract` deterministic rule extractor.
 * - `./daily-harvester.js` — `DailyHarvesterContract` watermark → collect → synthesize → stage.
 *
 * The package-level `packages/core/src/index.ts` barrel is owned by the downstream Cut 3
 * `@wikiwiz/core` barrel ticket (`WOS-20`) and is intentionally not touched here.
 */

export * from "./zstd-frames.js";
export * from "./hygiene.js";
export * from "./trajectory-source.js";
export * from "./adapters/index.js";
export * from "./structural-staleness.js";
export * from "./git-commit-source.js";
export * from "./synthesizer.js";
export * from "./daily-harvester.js";
