/**
 * Browser-safe types for WikiWiz's scheduled knowledge metabolism (`WOS-20`, Cut 3).
 *
 * The two metabolism speeds from `spec-context-compiler-and-metabolism` §2 are activated as DSH
 * `Automation tasks` schedules. `ScheduleTemplate` mirrors the model-facing `schedule_create` tool
 * parameters exactly (`title`, `prompt`, `rrule`, `target`) so a host session can pass a template
 * through without translation.
 *
 * This module is pure data + validation: it has zero runtime imports (no `node:*` builtins and no
 * host SDK packages), so future client surfaces may import it too.
 */

/** `schedule_create` targets: where each delivered run executes. */
export const SCHEDULE_TARGETS = ["new", "this_session", "new_once"] as const;

/** One of DSH `schedule_create`'s accepted `target` values. */
export type ScheduleTarget = (typeof SCHEDULE_TARGETS)[number];

/**
 * A ready-to-activate DSH `Automation tasks` schedule: exactly the four required
 * `schedule_create` tool parameters, in the tool's documented shape.
 */
export interface ScheduleTemplate {
  /**
   * Task name: action plus object, at most 120 characters, and no timing, status, or work-item
   * ids (`schedule_create` trims it and rejects longer titles).
   */
  readonly title: string;
  /** Non-empty, self-contained instruction delivered to the new session at each occurrence. */
  readonly prompt: string;
  /**
   * RFC 5545 subset DSH accepts: exactly one normalized `DTSTART` line, a `\n`, then exactly one
   * `RRULE` line. No trailing newline and no extra lines.
   */
  readonly rrule: string;
  /** Where each delivered run executes. Both WikiWiz templates use `"new"`. */
  readonly target: ScheduleTarget;
}

/** DSH rejects `Automation tasks` titles longer than this (`schedule_create`). */
export const SCHEDULE_TITLE_MAX_CHARS = 120;

/** Cognitive postures WikiWiz routes work by and the templates declare (`AGENTS.md` §3). */
export const SCHEDULE_TEMPLATE_TIERS = ["Economy", "Frontier"] as const;

/** One of the two vendor-neutral cognitive postures the metabolism templates declare. */
export type ScheduleTemplateTier = (typeof SCHEDULE_TEMPLATE_TIERS)[number];

/** Template field a validation error belongs to (`template` covers malformed containers). */
export type ScheduleTemplateField = "template" | "title" | "prompt" | "rrule" | "target";

/** Typed, non-throwing schedule-template validation failures. */
export type ScheduleTemplateErrorCode =
  | "TEMPLATE_INVALID"
  | "TITLE_MISSING"
  | "TITLE_TOO_LONG"
  | "TITLE_FORBIDDEN_TOKEN"
  | "RRULE_MISSING"
  | "DTSTART_MISSING"
  | "DTSTART_DUPLICATE"
  | "DTSTART_FORMAT_INVALID"
  | "DTSTART_TIME_ZONE_INVALID"
  | "DTSTART_LOCAL_TIME_INVALID"
  | "RRULE_LINE_MISSING"
  | "RRULE_DUPLICATE"
  | "RRULE_SHAPE_INVALID"
  | "RRULE_MISSING_FREQ"
  | "RRULE_UNSUPPORTED_FREQ"
  | "TARGET_INVALID"
  | "PROMPT_MISSING"
  | "PROMPT_MISSING_WORKSPACE"
  | "PROMPT_MISSING_TIER_POSTURE"
  | "PROMPT_MISSING_COMPLETION_RECEIPT";

/** One actionable schedule-template validation failure. */
export interface ScheduleTemplateValidationError {
  readonly code: ScheduleTemplateErrorCode;
  readonly field: ScheduleTemplateField;
  readonly message: string;
}

/** Validation succeeded: the template is safe to pass to `schedule_create` verbatim. */
export interface ScheduleTemplateValidationSuccess {
  readonly ok: true;
}

/** Validation failed; `errors` carries every independently detectable problem. */
export interface ScheduleTemplateValidationFailure {
  readonly ok: false;
  readonly errors: readonly ScheduleTemplateValidationError[];
}

/** Discriminated, non-throwing validation result (`if (result.ok) ...`). */
export type ScheduleTemplateValidationResult =
  | ScheduleTemplateValidationSuccess
  | ScheduleTemplateValidationFailure;
