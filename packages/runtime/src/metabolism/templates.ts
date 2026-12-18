/**
 * Ready-to-activate DSH `Automation tasks` schedule templates for WikiWiz's three-speed knowledge
 * metabolism (`WOS-20`, Cut 3; `spec-context-compiler-and-metabolism` §2).
 *
 * - Speed 1: `DAILY_HARVESTER_SCHEDULE_TEMPLATE` — the `Economy` **Sweeper** (`D010`, `WOS-64`):
 *   receipt/commit scan plus corpus-wide contradiction, `needs-review` staleness, duplicate-note
 *   cluster, and `Home` story-drift checks.
 * - Speed 2: `WEEKLY_GARDENER_SCHEDULE_TEMPLATE` — weekly `Frontier` Epistemic Gardener.
 *
 * Terminology note (`D010`): the human-visible routine is **`Sweeper`** (`Sweep`), not
 * "Harvester". The exported `DAILY_HARVESTER_*` identifiers stay stable so existing Automation
 * tasks, receipts, and the `harvest`/`garden` CLI cadence keep working unchanged.
 *
 * Both templates are plain `schedule_create(title, prompt, rrule, target)` parameters: call the tool
 * with these fields verbatim from an `Automation tasks` surface. Their prompts are fully
 * self-contained (workspace resolution, tier posture, `wikiwiz harvest`/`wikiwiz garden` invocation
 * with a manual fallback, staging, quarantine, completion receipt) so each delivered session needs
 * no conversation history.
 *
 * Pure data: no `node:*` builtins and no host SDK imports, so this module stays browser-safe.
 */

import { MAX_STAGED_PROPOSALS, MIN_STAGED_PROPOSALS } from "./validate.js";
import type { ScheduleTemplate, ScheduleTemplateTier } from "./types.js";

/** Speed 1 cognitive posture: deterministic, spec-locked harvesting (`AGENTS.md` §3). */
export const DAILY_HARVESTER_TIER: ScheduleTemplateTier = "Economy";

/** Speed 2 cognitive posture: ambiguity resolution and contradiction synthesis. */
export const WEEKLY_GARDENER_TIER: ScheduleTemplateTier = "Frontier";

/**
 * Action-plus-object task names (no timing, status, or ids; `schedule_create` caps at 120).
 *
 * The daily task is the Sweeper (`D010`): one `Sweep` pass over receipts plus the corpus audit.
 */
export const DAILY_HARVESTER_TITLE = "Sweep WikiWiz session receipts";
export const WEEKLY_GARDENER_TITLE = "Garden WikiWiz epistemic graph";

/**
 * Wall-clock anchors for the `DTSTART` lines. Both are intentionally in the past: DSH starts
 * delivery at the first occurrence *after* activation, so a past anchor makes a freshly activated
 * schedule fire on its next cadence slot instead of waiting for the anchor year.
 */
export const DAILY_HARVESTER_DTSTART_LOCAL_TIME = "20260101T060000";
export const WEEKLY_GARDENER_DTSTART_LOCAL_TIME = "20260105T070000";

/** Daily cadence at 06:00 local (`schedule_create` accepts `DAILY` plus clock parts). */
export const DAILY_HARVESTER_RRULE = "FREQ=DAILY;BYHOUR=6;BYMINUTE=0";

/** Weekly cadence on Monday at 07:00 local. */
export const WEEKLY_GARDENER_RRULE = "FREQ=WEEKLY;BYDAY=MO;BYHOUR=7;BYMINUTE=0";

/** Fallback when the host cannot report a local IANA zone. */
const FALLBACK_TIME_ZONE = "UTC";

/** Per-template overrides. Both default to the host's resolved local zone. */
export interface MetabolismScheduleTemplateOptions {
  /** IANA time zone for the `DTSTART` line (e.g. `America/Toronto`); defaults to the local zone. */
  readonly timeZone?: string;
}

/**
 * Resolves the host's local IANA time zone in a browser-safe way (`Intl`, never `node:*`), falling
 * back to `UTC` on engines that cannot report one.
 */
export function resolveLocalTimeZone(): string {
  try {
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof timeZone === "string" && timeZone.length > 0) return timeZone;
  } catch {
    // Older/embedded engines: fall through to the deterministic UTC fallback.
  }
  return FALLBACK_TIME_ZONE;
}

function buildRrule(timeZone: string, localStart: string, rule: string): string {
  return `DTSTART;TZID=${timeZone}:${localStart}\nRRULE:${rule}`;
}

function renderHarvesterPrompt(): string {
  return [
    `Tier posture: ${DAILY_HARVESTER_TIER} (deterministic, spec-locked sweeping; no architectural rulings).`,
    "",
    "Workspace: resolve the WikiWiz workspace from the agent session's working directory (workspace_path auto-resolves there). Pass `--workspace .` or the absolute path, and read canonical refs/heads/main truth - never a drifted local checkout.",
    "",
    "Run one Sweeper pass (the `Sweep` routine behind the sidebar's `Sweeper` footer):",
    `1. Receipt scan - execute \`wikiwiz harvest --workspace . --json\` (add \`--dry-run\` to preview, \`--max-proposals ${MAX_STAGED_PROPOSALS}\` to stage only the ${MIN_STAGED_PROPOSALS}-${MAX_STAGED_PROPOSALS} highest-signal proposals, and \`--since\` / \`--until\` (ISO-8601 timestamps) to narrow the window). If the \`wikiwiz\` CLI is unavailable, load the bundled \`wikiwiz\` Turn-1 skill and run the equivalent scan manually: last 24h of session trajectories, landed main commits, [NEEDS FRONTIER] threads, newly completed issue closing receipts, and newly completed cut-line milestones.`,
    "2. Corpus audit - report, without staging anything, the count of unaddressed contradictions, spec/architecture nodes whose needs-review flag is stale, and duplicate exploratory-note clusters (two or more notes describing the same subject). Read-only checks: never edit a canonical node to make a count go down.",
    "3. Deduplicate overlapping learnings across parallel sessions into single coherent Context Diff proposals: landmines, killed-approaches, env-facts, decision supersessions, and spec reconciliations.",
    `4. Stage ${MIN_STAGED_PROPOSALS}-${MAX_STAGED_PROPOSALS} high-signal proposals in \`.wikiwiz/staging.sqlite\` for the WikiWeb Inbox (use \`proposals_submit\` when running manually). Escalate landmine-trap and decision-hint captures to Inbox; keep routine technical notes (working-note, env-fact, design-research) as exploratory notes on disk and never mutate active-truth or ratified-decision nodes - humans ratify in the Inbox.`,
    "5. Quarantine code/gate defects to the tracker Backlog as `[Triage] <title>` with the `finding` label; never route them into ready execution queues.",
    "6. Report a concise completion receipt: runId, sessionsScanned, commitsScanned, receiptsScanned, contradictionCount, staleSpecCount, noteClusterCount, proposalsSubmitted, proposalsCoalesced, findingsQuarantined, watermark, and open questions for humans.",
  ].join("\n");
}

function renderGardenerPrompt(): string {
  return [
    `Tier posture: ${WEEKLY_GARDENER_TIER} (ambiguity resolution, contradiction synthesis, and governance-grade proposals; escalate rather than guess).`,
    "",
    "Workspace: resolve the WikiWiz workspace from the agent session's working directory (workspace_path auto-resolves there). Pass `--workspace .` or the absolute path, and read canonical refs/heads/main truth - never a drifted local checkout.",
    "",
    "Run the Weekly Epistemic Gardener:",
    "1. Execute `wikiwiz garden --workspace . --json` (add `--dry-run` to preview, `--completed-phase` (repeatable, one per finished cut-line phase), and `--since` / `--until` (ISO-8601 timestamps) to narrow the window). If the `wikiwiz` CLI is unavailable, load the bundled `wikiwiz` Turn-1 skill and run the equivalent garden manually.",
    "2. Spec-to-reality drift audit: compare landed code/execution changes and delivery states against active-truth spec and architecture nodes; flag unspoken drift.",
    "3. Contradiction, staleness & evidence sweep: audit needs-review cascades, hypothesis nodes whose challenges evidence passed review thresholds, and expired cut-line non-goals ready for archival.",
    "4. Progressive formalization: cluster recurring exploratory notes and .wikiwiz/telemetry.sqlite Context Misses into proposed playbook/architecture nodes.",
    "5. Meta-learning: inspect Ratification Inbox rejection patterns and propose refinements to the harvesting playbook node to tune signal-to-noise.",
    "6. Quarantine code/gate defects to the tracker Backlog as `[Triage] <title>` with the `finding` label; stage knowledge updates as Context Diffs in `.wikiwiz/staging.sqlite` for the WikiWeb Ratification Inbox - never mutate active-truth or ratified-decision nodes.",
    "7. Report a concise completion receipt: runId, window, driftFindings by kind, contextMissClusters, proposalsSubmitted, proposalsCoalesced, findingsQuarantined, meta-learning playbook verdict, watermark, and open questions for humans.",
  ].join("\n");
}

/** Builds the Speed 1 daily `Economy` Sweeper schedule (`target: "new"`). */
export function createDailyHarvesterScheduleTemplate(
  options: MetabolismScheduleTemplateOptions = {},
): ScheduleTemplate {
  const timeZone = options.timeZone ?? resolveLocalTimeZone();
  return {
    title: DAILY_HARVESTER_TITLE,
    prompt: renderHarvesterPrompt(),
    rrule: buildRrule(timeZone, DAILY_HARVESTER_DTSTART_LOCAL_TIME, DAILY_HARVESTER_RRULE),
    target: "new",
  };
}

/** Builds the Speed 2 weekly `Frontier` gardener schedule (`target: "new"`). */
export function createWeeklyGardenerScheduleTemplate(
  options: MetabolismScheduleTemplateOptions = {},
): ScheduleTemplate {
  const timeZone = options.timeZone ?? resolveLocalTimeZone();
  return {
    title: WEEKLY_GARDENER_TITLE,
    prompt: renderGardenerPrompt(),
    rrule: buildRrule(timeZone, WEEKLY_GARDENER_DTSTART_LOCAL_TIME, WEEKLY_GARDENER_RRULE),
    target: "new",
  };
}

/** Speed 1 Sweeper template, activated as-is: daily 06:00 local, `Economy`, fresh session per run. */
export const DAILY_HARVESTER_SCHEDULE_TEMPLATE: ScheduleTemplate =
  createDailyHarvesterScheduleTemplate();

/** Speed 2 template, activated as-is: Monday 07:00 local, `Frontier`, fresh session per run. */
export const WEEKLY_GARDENER_SCHEDULE_TEMPLATE: ScheduleTemplate =
  createWeeklyGardenerScheduleTemplate();
