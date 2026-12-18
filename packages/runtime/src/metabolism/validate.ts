/**
 * Deterministic, non-throwing validation for WikiWiz `Automation tasks` schedule templates
 * (`WOS-20`, Cut 3).
 *
 * `schedule_create` fails opaquely on the DSH side, so every template is checked offline before a
 * session passes it through: exactly one `DTSTART` line then exactly one `RRULE` line, a real IANA
 * time zone, a parsable local start time, a supported `FREQ`, a legal `target`, a short
 * action-plus-object `title`, and a self-contained prompt that names its workspace, tier posture,
 * and completion receipt.
 *
 * Validation returns typed errors instead of throwing: callers render them, they never crash a
 * browser surface.
 */

import { SCHEDULE_TARGETS, SCHEDULE_TITLE_MAX_CHARS } from "./types.js";
import type {
  ScheduleTemplate,
  ScheduleTemplateErrorCode,
  ScheduleTemplateField,
  ScheduleTemplateValidationError,
  ScheduleTemplateValidationResult,
} from "./types.js";

/** Speed 1 stages 3-7 high-signal Context Diffs per run (`spec-...` §2 Speed 1). */
export const MIN_STAGED_PROPOSALS = 3;
export const MAX_STAGED_PROPOSALS = 7;

/**
 * RFC 5545 `FREQ` values DSH supports. `SECONDLY` is explicitly unsupported by `schedule_create`;
 * `MINUTELY`/`HOURLY` accept no `BY*` parts (the templates use `DAILY`/`WEEKLY` plus clock parts).
 */
const SUPPORTED_RRULE_FREQUENCIES: ReadonlySet<string> = new Set([
  "MINUTELY",
  "HOURLY",
  "DAILY",
  "WEEKLY",
  "MONTHLY",
  "YEARLY",
]);

/** One exact `DTSTART;TZID=<IANA zone>:YYYYMMDDTHHMMSS` local-time line (no UTC `Z` form). */
const DTSTART_LINE_PATTERN = /^DTSTART;TZID=([^:]+):(\d{8}T\d{6})$/;

/** IANA zone grammar (`Area/Location`, e.g. `America/Toronto` or `UTC`); fixed offsets fail. */
const IANA_TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

const LOCAL_DATE_TIME_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * Tokens `schedule_create` guidance forbids in a task title: timing, status, and work-item ids all
 * belong in `rrule`/`prompt`, never in the action-plus-object title.
 */
const FORBIDDEN_TITLE_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly pattern: RegExp;
}> = [
  { label: "a clock time", pattern: /\b\d{1,2}:\d{2}\b/ },
  { label: "an ISO date", pattern: /\b\d{4}-\d{2}-\d{2}\b/ },
  {
    label: "a cadence word",
    pattern: /\b(?:daily|weekly|monthly|hourly|nightly|every|o'?clock)\b/i,
  },
  {
    label: "a weekday",
    pattern:
      /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b/i,
  },
  {
    label: "a month name",
    pattern:
      /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/i,
  },
  {
    label: "a status word",
    pattern:
      /\b(?:todo|to-do|backlog|in[\s-]?progress|done|closed|blocked|canceled|cancelled|triage)\b/i,
  },
  { label: "a work-item id", pattern: /\b[A-Z]{2,}-\d+\b/ },
  { label: "a Linear work ref", pattern: /linear:\/\//i },
  { label: "an issue number", pattern: /#\d+/ },
  { label: "a bracketed suffix", pattern: /\[[^\]]*\]/ },
  { label: "a schedule id", pattern: /\bsched[_-]?[a-z0-9]{4,}\b/i },
];

function toValidationError(
  code: ScheduleTemplateErrorCode,
  field: ScheduleTemplateField,
  message: string,
): ScheduleTemplateValidationError {
  return { code, field, message };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  return DAYS_IN_MONTH[month - 1] ?? 0;
}

/**
 * True when `timeZone` is an IANA zone id the host's `Intl` can resolve. Fixed offsets such as
 * `+05:00` are rejected by the grammar before `Intl` is consulted, because `schedule_create`
 * requires an IANA zone (or `Etc/GMT±N`).
 */
export function isValidIanaTimeZone(timeZone: string): boolean {
  if (!IANA_TIME_ZONE_PATTERN.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * True when `localTime` is a real `YYYYMMDDTHHMMSS` wall-clock time (leap years included), i.e. a
 * time that exists locally on that calendar day.
 */
export function isValidRruleLocalDateTime(localTime: string): boolean {
  const match = LOCAL_DATE_TIME_PATTERN.exec(localTime);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  return true;
}

function validateTitle(template: ScheduleTemplate, errors: ScheduleTemplateValidationError[]): void {
  const title: unknown = (template as { title?: unknown }).title;
  if (typeof title !== "string" || title.trim().length === 0) {
    errors.push(
      toValidationError(
        "TITLE_MISSING",
        "title",
        '`title` must be a non-empty action-plus-object string (e.g. "Harvest WikiWiz session receipts").',
      ),
    );
    return;
  }
  if (title.length > SCHEDULE_TITLE_MAX_CHARS) {
    errors.push(
      toValidationError(
        "TITLE_TOO_LONG",
        "title",
        `\`title\` is ${title.length} characters; schedule_create rejects anything above ${SCHEDULE_TITLE_MAX_CHARS}.`,
      ),
    );
  }
  for (const forbidden of FORBIDDEN_TITLE_PATTERNS) {
    if (forbidden.pattern.test(title)) {
      errors.push(
        toValidationError(
          "TITLE_FORBIDDEN_TOKEN",
          "title",
          `\`title\` must name only action plus object but contains ${forbidden.label}; keep timing, status, and ids out of the title.`,
        ),
      );
    }
  }
}

function validateRrule(template: ScheduleTemplate, errors: ScheduleTemplateValidationError[]): void {
  const rrule: unknown = (template as { rrule?: unknown }).rrule;
  if (typeof rrule !== "string" || rrule.trim().length === 0) {
    errors.push(
      toValidationError(
        "RRULE_MISSING",
        "rrule",
        "`rrule` must be one `DTSTART` line followed by one `RRULE` line, separated by a newline.",
      ),
    );
    return;
  }

  const lines = rrule
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const dtstartLines = lines.filter((line) => /^DTSTART\b/i.test(line));
  const rruleLines = lines.filter((line) => /^RRULE\b/i.test(line));

  if (dtstartLines.length === 0) {
    errors.push(
      toValidationError(
        "DTSTART_MISSING",
        "rrule",
        "`rrule` is missing its `DTSTART;TZID=<IANA zone>:YYYYMMDDTHHMMSS` line.",
      ),
    );
  } else if (dtstartLines.length > 1) {
    errors.push(
      toValidationError(
        "DTSTART_DUPLICATE",
        "rrule",
        "`rrule` must contain exactly one `DTSTART` line.",
      ),
    );
  }

  if (rruleLines.length === 0) {
    errors.push(
      toValidationError("RRULE_LINE_MISSING", "rrule", "`rrule` is missing its `RRULE:` line."),
    );
  } else if (rruleLines.length > 1) {
    errors.push(
      toValidationError("RRULE_DUPLICATE", "rrule", "`rrule` must contain exactly one `RRULE` line."),
    );
  }

  if (
    dtstartLines.length === 1 &&
    rruleLines.length === 1 &&
    (lines.length !== 2 ||
      !/^DTSTART\b/i.test(lines[0] ?? "") ||
      !/^RRULE:/i.test(lines[1] ?? ""))
  ) {
    errors.push(
      toValidationError(
        "RRULE_SHAPE_INVALID",
        "rrule",
        "`rrule` must be exactly [one `DTSTART...` line, one `RRULE:FREQ=...` line], in that order and with no extra lines or trailing newline.",
      ),
    );
  }

  if (dtstartLines.length === 1) {
    const dtstartLine = dtstartLines[0] ?? "";
    const match = DTSTART_LINE_PATTERN.exec(dtstartLine);
    if (match === null) {
      errors.push(
        toValidationError(
          "DTSTART_FORMAT_INVALID",
          "rrule",
          "`DTSTART` must be `DTSTART;TZID=<IANA zone>:YYYYMMDDTHHMMSS` (no UTC `Z` form, no fixed offset).",
        ),
      );
    } else {
      const timeZone = match[1] ?? "";
      const localTime = match[2] ?? "";
      if (!isValidIanaTimeZone(timeZone)) {
        errors.push(
          toValidationError(
            "DTSTART_TIME_ZONE_INVALID",
            "rrule",
            `\`DTSTART\` time zone "${timeZone}" is not an IANA zone id the host can resolve.`,
          ),
        );
      }
      if (!isValidRruleLocalDateTime(localTime)) {
        errors.push(
          toValidationError(
            "DTSTART_LOCAL_TIME_INVALID",
            "rrule",
            `\`DTSTART\` local time "${localTime}" is not a real local date/time (expected YYYYMMDDTHHMMSS).`,
          ),
        );
      }
    }
  }

  if (rruleLines.length === 1) {
    const rruleBody = (rruleLines[0] ?? "").replace(/^RRULE:/i, "");
    const firstPart = rruleBody.split(";")[0] ?? "";
    const frequencyMatch = /^FREQ=([A-Za-z]+)$/.exec(firstPart);
    if (frequencyMatch === null) {
      errors.push(
        toValidationError(
          "RRULE_MISSING_FREQ",
          "rrule",
          "`RRULE` must start with `FREQ=<frequency>` (e.g. `RRULE:FREQ=WEEKLY;BYDAY=MO`).",
        ),
      );
    } else {
      const frequency = (frequencyMatch[1] ?? "").toUpperCase();
      if (!SUPPORTED_RRULE_FREQUENCIES.has(frequency)) {
        errors.push(
          toValidationError(
            "RRULE_UNSUPPORTED_FREQ",
            "rrule",
            `\`RRULE\` frequency "${frequency}" is not supported by schedule_create (supported: ${[...SUPPORTED_RRULE_FREQUENCIES].join(", ")}).`,
          ),
        );
      }
    }
  }
}

function validateTarget(
  template: ScheduleTemplate,
  errors: ScheduleTemplateValidationError[],
): void {
  const target: unknown = (template as { target?: unknown }).target;
  if (typeof target !== "string" || !(SCHEDULE_TARGETS as readonly string[]).includes(target)) {
    errors.push(
      toValidationError(
        "TARGET_INVALID",
        "target",
        `\`target\` must be one of ${SCHEDULE_TARGETS.map((value) => `"${value}"`).join(" | ")}.`,
      ),
    );
  }
}

function validatePrompt(
  template: ScheduleTemplate,
  errors: ScheduleTemplateValidationError[],
): void {
  const prompt: unknown = (template as { prompt?: unknown }).prompt;
  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    errors.push(
      toValidationError(
        "PROMPT_MISSING",
        "prompt",
        "`prompt` must be a non-empty, self-contained instruction delivered at each occurrence.",
      ),
    );
    return;
  }
  if (!/\bworkspace\b/i.test(prompt)) {
    errors.push(
      toValidationError(
        "PROMPT_MISSING_WORKSPACE",
        "prompt",
        "`prompt` must say how the workspace is resolved (`workspace_path` / `--workspace`) so the scheduled session is self-contained.",
      ),
    );
  }
  if (!/\btier posture\b/i.test(prompt) || !/\b(?:Economy|Frontier)\b/.test(prompt)) {
    errors.push(
      toValidationError(
        "PROMPT_MISSING_TIER_POSTURE",
        "prompt",
        '`prompt` must declare its cognitive posture, e.g. "Tier posture: Economy" or "Tier posture: Frontier".',
      ),
    );
  }
  if (!/\breceipt\b/i.test(prompt)) {
    errors.push(
      toValidationError(
        "PROMPT_MISSING_COMPLETION_RECEIPT",
        "prompt",
        "`prompt` must require a completion receipt (what ran, what was staged, what was quarantined, open questions).",
      ),
    );
  }
}

/**
 * Validates a `schedule_create`-compatible template without throwing.
 *
 * Returns every independently detectable error (`ok: false` plus `errors[]`), or `ok: true` when
 * the four tool parameters are safe to submit verbatim.
 */
export function validateScheduleTemplate(
  template: ScheduleTemplate,
): ScheduleTemplateValidationResult {
  if (template === null || typeof template !== "object") {
    return {
      ok: false,
      errors: [
        toValidationError(
          "TEMPLATE_INVALID",
          "template",
          "Schedule template must be an object with `title`, `prompt`, `rrule`, and `target`.",
        ),
      ],
    };
  }

  const errors: ScheduleTemplateValidationError[] = [];
  validateTitle(template, errors);
  validateRrule(template, errors);
  validateTarget(template, errors);
  validatePrompt(template, errors);

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
