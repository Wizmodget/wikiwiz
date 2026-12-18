/**
 * Metabolism schedule-template suite (`WOS-20`, Cut 3; `test/host/metabolism-templates.test.ts`).
 *
 * Verifies the two `schedule_create`-compatible DSH `Automation tasks` templates
 * (`spec-context-compiler-and-metabolism` §2):
 * - Speed 1 daily `Economy` Receipt & Session Harvester.
 * - Speed 2 weekly `Frontier` Epistemic Gardener.
 *
 * Covers template invariants (four exact tool parameters, `target: "new"`, RFC 5545
 * `DTSTART;TZID=<IANA zone>:YYYYMMDDTHHMMSS` + `RRULE:FREQ=...` pairs, self-contained prompts),
 * the non-throwing validator's accept/reject matrix, multi-error accumulation, and the module's
 * browser-safety (no `node:*` / `@deepseek-ai/*` runtime imports).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DAILY_HARVESTER_DTSTART_LOCAL_TIME,
  DAILY_HARVESTER_SCHEDULE_TEMPLATE,
  DAILY_HARVESTER_TITLE,
  MAX_STAGED_PROPOSALS,
  MIN_STAGED_PROPOSALS,
  SCHEDULE_TARGETS,
  SCHEDULE_TITLE_MAX_CHARS,
  WEEKLY_GARDENER_DTSTART_LOCAL_TIME,
  WEEKLY_GARDENER_SCHEDULE_TEMPLATE,
  WEEKLY_GARDENER_TITLE,
  createDailyHarvesterScheduleTemplate,
  createWeeklyGardenerScheduleTemplate,
  isValidIanaTimeZone,
  isValidRruleLocalDateTime,
  resolveLocalTimeZone,
  validateScheduleTemplate,
} from "@wikiwiz/runtime";
import type {
  ScheduleTarget,
  ScheduleTemplate,
  ScheduleTemplateErrorCode,
} from "@wikiwiz/runtime";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Compiled suite lives at `dist/__tests__/test/host/`; four levels up is the plugin root.
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");
const METABOLISM_SOURCE_DIR = path.resolve(PLUGIN_ROOT, "../runtime/src/metabolism");

const DAILY = DAILY_HARVESTER_SCHEDULE_TEMPLATE;
const WEEKLY = WEEKLY_GARDENER_SCHEDULE_TEMPLATE;

function withOverrides(overrides: Partial<ScheduleTemplate>): ScheduleTemplate {
  return { ...DAILY_HARVESTER_SCHEDULE_TEMPLATE, ...overrides };
}

function errorCodesOf(template: ScheduleTemplate): readonly ScheduleTemplateErrorCode[] {
  const result = validateScheduleTemplate(template);
  assert.equal(result.ok, false, "expected schedule template validation to fail");
  return result.ok ? [] : result.errors.map((entry) => entry.code);
}

function expectError(
  template: ScheduleTemplate,
  code: ScheduleTemplateErrorCode,
  label: string,
): void {
  const codes = errorCodesOf(template);
  assert.ok(codes.includes(code), `${label}: expected ${code}; got [${codes.join(", ")}]`);
}

function rruleOf(timeZone: string, localStart: string, rule: string): string {
  return `DTSTART;TZID=${timeZone}:${localStart}\nRRULE:${rule}`;
}

describe("metabolism schedule templates: shipped constants", () => {
  it("exports two valid schedule_create-compatible templates", () => {
    for (const template of [DAILY, WEEKLY]) {
      const result = validateScheduleTemplate(template);
      assert.deepEqual(
        result,
        { ok: true },
        `shipped template "${template.title}" must validate: ${
          result.ok ? "" : JSON.stringify(result.errors)
        }`,
      );
      assert.deepEqual(Object.keys(template).sort(), ["prompt", "rrule", "target", "title"]);
    }
    assert.notEqual(DAILY.title, WEEKLY.title);
  });

  it("ships one Speed 1 Economy template and one Speed 2 Frontier template", () => {
    assert.match(DAILY.prompt, /\bTier posture: Economy\b/);
    assert.match(WEEKLY.prompt, /\bTier posture: Frontier\b/);
    assert.doesNotMatch(DAILY.prompt, /\bTier posture: Frontier\b/);
    assert.doesNotMatch(WEEKLY.prompt, /\bTier posture: Economy\b/);
  });

  it("always targets a fresh session per occurrence", () => {
    assert.equal(DAILY.target, "new");
    assert.equal(WEEKLY.target, "new");
    assert.ok((SCHEDULE_TARGETS as readonly string[]).includes("new"));
  });

  it("keeps titles action-plus-object within the DSH 120-character cap", () => {
    assert.equal(DAILY.title, DAILY_HARVESTER_TITLE);
    assert.equal(WEEKLY.title, WEEKLY_GARDENER_TITLE);
    for (const title of [DAILY.title, WEEKLY.title]) {
      assert.ok(title.length > 0 && title.length <= SCHEDULE_TITLE_MAX_CHARS);
      assert.equal(title, title.trim());
    }
  });

  it("encodes each speed as exactly one DTSTART line and one RRULE line", () => {
    for (const template of [DAILY, WEEKLY]) {
      assert.ok(!template.rrule.includes("\r"), "rrule must use bare \\n separators");
      assert.ok(!template.rrule.endsWith("\n"), "rrule must not have a trailing newline");
      const lines = template.rrule.split("\n");
      assert.equal(lines.length, 2, `${template.title}: rrule must have exactly two lines`);
      assert.match(lines[0] ?? "", /^DTSTART;TZID=[^:]+:\d{8}T\d{6}$/);
      assert.match(lines[1] ?? "", /^RRULE:FREQ=[A-Z]+(?:;.+)?$/);
    }

    const expectedTimeZone = resolveLocalTimeZone();
    assert.equal(DAILY.rrule, rruleOf(expectedTimeZone, DAILY_HARVESTER_DTSTART_LOCAL_TIME, "FREQ=DAILY;BYHOUR=6;BYMINUTE=0"));
    assert.equal(
      WEEKLY.rrule,
      rruleOf(expectedTimeZone, WEEKLY_GARDENER_DTSTART_LOCAL_TIME, "FREQ=WEEKLY;BYDAY=MO;BYHOUR=7;BYMINUTE=0"),
    );
    assert.match(DAILY.rrule, /^RRULE:FREQ=DAILY;BYHOUR=6;BYMINUTE=0$/m);
    assert.match(WEEKLY.rrule, /^RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=7;BYMINUTE=0$/m);
  });

  it("builds valid templates for an explicit IANA zone", () => {
    for (const timeZone of ["Asia/Shanghai", "America/Toronto", "Europe/Berlin", "UTC"]) {
      const daily = createDailyHarvesterScheduleTemplate({ timeZone });
      const weekly = createWeeklyGardenerScheduleTemplate({ timeZone });
      assert.equal(validateScheduleTemplate(daily).ok, true, `daily template for ${timeZone}`);
      assert.equal(validateScheduleTemplate(weekly).ok, true, `weekly template for ${timeZone}`);
      assert.ok(daily.rrule.includes(`DTSTART;TZID=${timeZone}:`));
      assert.ok(weekly.rrule.includes(`DTSTART;TZID=${timeZone}:`));
    }
  });
});

describe("metabolism prompts: self-contained execution instructions", () => {
  it("the daily prompt drives wikiwiz harvest with a manual fallback and Economy guardrails", () => {
    const { prompt } = DAILY;
    for (const required of [
      "workspace",
      "workspace_path",
      "--workspace .",
      "refs/heads/main",
      "Tier posture: Economy",
      "wikiwiz harvest",
      "--json",
      "--dry-run",
      "--max-proposals",
      "--since",
      "--until",
      "Turn-1 skill",
      "session trajectories",
      "landed main commits",
      "[NEEDS FRONTIER]",
      "closing receipts",
      ".wikiwiz/staging.sqlite",
      "3-7",
      "proposals_submit",
      "active-truth",
      "ratified-decision",
      "[Triage]",
      "finding",
      "Backlog",
      "completion receipt",
    ]) {
      assert.ok(prompt.includes(required), `daily prompt must mention ${JSON.stringify(required)}`);
    }
    assert.ok(prompt.includes(`${MIN_STAGED_PROPOSALS}-${MAX_STAGED_PROPOSALS}`));
    assert.equal(prompt.includes("--no-linear"), false);
    assert.equal(prompt.includes("session.v4.jsonl.zstd"), false);
    assert.equal(prompt.includes("WOS-*"), false);
  });

  it("renders only valid CLI flag values and never a numeric range as a flag value", () => {
    for (const template of [DAILY, WEEKLY]) {
      // Regression: `--max-proposals 3-7` was rendered as a literal flag value and the CLI parser
      // (integer-only) rejects it with exit 2. Flags must never be given a range as their value.
      assert.doesNotMatch(
        template.prompt,
        /--[a-z][a-z-]*\s+\d+-\d+/,
        `${template.title}: a flag must never render a numeric range as its value`,
      );
    }
    const harvestBounds = [...DAILY.prompt.matchAll(/--max-proposals\s+([^\s`]+)/g)];
    assert.ok(harvestBounds.length > 0, "daily prompt must bound --max-proposals");
    for (const match of harvestBounds) {
      const value = match[1] ?? "";
      assert.match(
        value,
        /^\d+$/,
        `--max-proposals value ${JSON.stringify(value)} must be a single integer`,
      );
      const bound = Number(value);
      assert.ok(
        bound >= MIN_STAGED_PROPOSALS && bound <= MAX_STAGED_PROPOSALS,
        `--max-proposals ${bound} must sit inside the ${MIN_STAGED_PROPOSALS}-${MAX_STAGED_PROPOSALS} band`,
      );
    }
  });

  it("the weekly prompt drives wikiwiz garden through all four Frontier passes", () => {
    const { prompt } = WEEKLY;
    for (const required of [
      "workspace",
      "workspace_path",
      "--workspace .",
      "refs/heads/main",
      "Tier posture: Frontier",
      "wikiwiz garden",
      "--json",
      "--dry-run",
      "--completed-phase",
      "Turn-1 skill",
      "drift audit",
      "Contradiction, staleness & evidence sweep",
      "formalization",
      "Meta-learning",
      "playbook",
      ".wikiwiz/staging.sqlite",
      "active-truth",
      "ratified-decision",
      "[Triage]",
      "finding",
      "Backlog",
      "completion receipt",
    ]) {
      assert.ok(prompt.includes(required), `weekly prompt must mention ${JSON.stringify(required)}`);
    }
  });
});

describe("validateScheduleTemplate: malformed rrule rejection matrix", () => {
  const rejections: ReadonlyArray<{
    readonly label: string;
    readonly rrule: string;
    readonly code: ScheduleTemplateErrorCode;
  }> = [
    { label: "empty rrule", rrule: "", code: "RRULE_MISSING" },
    { label: "missing RRULE line", rrule: "DTSTART;TZID=UTC:20260101T060000", code: "RRULE_LINE_MISSING" },
    { label: "missing DTSTART line", rrule: "RRULE:FREQ=DAILY", code: "DTSTART_MISSING" },
    {
      label: "duplicate DTSTART",
      rrule: "DTSTART;TZID=UTC:20260101T060000\nDTSTART;TZID=UTC:20260102T060000\nRRULE:FREQ=DAILY",
      code: "DTSTART_DUPLICATE",
    },
    {
      label: "duplicate RRULE",
      rrule: "DTSTART;TZID=UTC:20260101T060000\nRRULE:FREQ=DAILY\nRRULE:FREQ=WEEKLY",
      code: "RRULE_DUPLICATE",
    },
    {
      label: "extra third line",
      rrule: "DTSTART;TZID=UTC:20260101T060000\nRRULE:FREQ=DAILY\nX-WR-CALNAME:WikiWiz",
      code: "RRULE_SHAPE_INVALID",
    },
    {
      label: "reversed order",
      rrule: "RRULE:FREQ=DAILY\nDTSTART;TZID=UTC:20260101T060000",
      code: "RRULE_SHAPE_INVALID",
    },
    { label: "missing TZID", rrule: "DTSTART:20260101T060000Z\nRRULE:FREQ=DAILY", code: "DTSTART_FORMAT_INVALID" },
    {
      label: "fixed-offset zone",
      rrule: "DTSTART;TZID=+05:00:20260101T060000\nRRULE:FREQ=DAILY",
      code: "DTSTART_FORMAT_INVALID",
    },
    {
      label: "unknown IANA zone",
      rrule: "DTSTART;TZID=Mars/Olympus:20260101T060000\nRRULE:FREQ=DAILY",
      code: "DTSTART_TIME_ZONE_INVALID",
    },
    {
      label: "impossible month",
      rrule: "DTSTART;TZID=UTC:20261301T060000\nRRULE:FREQ=DAILY",
      code: "DTSTART_LOCAL_TIME_INVALID",
    },
    {
      label: "impossible February day",
      rrule: "DTSTART;TZID=UTC:20260230T060000\nRRULE:FREQ=DAILY",
      code: "DTSTART_LOCAL_TIME_INVALID",
    },
    {
      label: "impossible hour",
      rrule: "DTSTART;TZID=UTC:20260101T240000\nRRULE:FREQ=DAILY",
      code: "DTSTART_LOCAL_TIME_INVALID",
    },
    {
      label: "RRULE without FREQ",
      rrule: "DTSTART;TZID=UTC:20260101T060000\nRRULE:BYDAY=MO",
      code: "RRULE_MISSING_FREQ",
    },
    {
      label: "unsupported SECONDLY frequency",
      rrule: "DTSTART;TZID=UTC:20260101T060000\nRRULE:FREQ=SECONDLY",
      code: "RRULE_UNSUPPORTED_FREQ",
    },
  ];

  it("rejects every malformed rrule with its typed error code", () => {
    for (const { label, rrule, code } of rejections) {
      expectError(withOverrides({ rrule }), code, label);
    }
  });
});

describe("validateScheduleTemplate: field rejection matrix", () => {
  it("rejects unknown schedule targets", () => {
    expectError(withOverrides({ target: "hourly" as unknown as ScheduleTarget }), "TARGET_INVALID", "bad target");
  });

  it("rejects titles over 120 characters but accepts the exact boundary", () => {
    expectError(
      withOverrides({ title: `Harvest receipts ${"x".repeat(SCHEDULE_TITLE_MAX_CHARS)}` }),
      "TITLE_TOO_LONG",
      "121+ char title",
    );
    const boundary = withOverrides({ title: "H".repeat(SCHEDULE_TITLE_MAX_CHARS) });
    assert.deepEqual(validateScheduleTemplate(boundary), { ok: true });
  });

  it("rejects titles that smuggle timing, status, or ids", () => {
    for (const title of [
      "Harvest receipts at 06:00",
      "Harvest receipts daily",
      "Harvest Monday receipts",
      "Harvest January receipts",
      "Harvest WOS-123 receipts",
      "Harvest linear://WOS-20 receipts",
      "[Triage] Harvest receipts",
      "Harvest closed receipts",
    ]) {
      expectError(withOverrides({ title }), "TITLE_FORBIDDEN_TOKEN", `forbidden title ${JSON.stringify(title)}`);
    }
  });

  it("rejects prompts that are not self-contained", () => {
    expectError(withOverrides({ prompt: "" }), "PROMPT_MISSING", "empty prompt");
    expectError(
      withOverrides({ prompt: DAILY.prompt.replace(/workspace/gi, "repo") }),
      "PROMPT_MISSING_WORKSPACE",
      "prompt without workspace resolution",
    );
    expectError(
      withOverrides({ prompt: DAILY.prompt.replace("Tier posture: Economy", "Mode: economy") }),
      "PROMPT_MISSING_TIER_POSTURE",
      "prompt without tier posture",
    );
    expectError(
      withOverrides({ prompt: DAILY.prompt.replace(/receipt/gi, "summary") }),
      "PROMPT_MISSING_COMPLETION_RECEIPT",
      "prompt without completion receipt",
    );
  });

  it("returns typed errors instead of throwing for malformed input", () => {
    const nullResult = validateScheduleTemplate(null as unknown as ScheduleTemplate);
    assert.equal(nullResult.ok, false);
    assert.ok(!nullResult.ok && nullResult.errors[0]?.code === "TEMPLATE_INVALID");

    const messy = validateScheduleTemplate(
      {
        title: "Harvest receipts at 06:00",
        prompt: "",
        rrule: "not-an-rrule",
        target: "bogus",
      } as unknown as ScheduleTemplate,
    );
    assert.equal(messy.ok, false);
    const errors = messy.ok ? [] : messy.errors;
    assert.ok(errors.length >= 4, `expected accumulated errors; got ${errors.length}`);
    for (const entry of errors) {
      assert.equal(typeof entry.code, "string");
      assert.ok(entry.code.length > 0);
      assert.ok(["template", "title", "prompt", "rrule", "target"].includes(entry.field));
      assert.ok(entry.message.length > 0);
    }
  });
});

describe("metabolism helper primitives", () => {
  it("validates IANA time zones and rejects fixed offsets", () => {
    for (const zone of ["UTC", "America/Toronto", "Asia/Shanghai", "Etc/GMT-5", "Europe/Berlin"]) {
      assert.equal(isValidIanaTimeZone(zone), true, `${zone} should be a valid IANA zone`);
    }
    for (const zone of ["+05:00", "Mars/Olympus", "", "Area With Space/Zone"]) {
      assert.equal(isValidIanaTimeZone(zone), false, `${JSON.stringify(zone)} should be rejected`);
    }
  });

  it("parses real local date-times, including leap days", () => {
    assert.equal(isValidRruleLocalDateTime("20240229T000000"), true);
    assert.equal(isValidRruleLocalDateTime("20260101T060000"), true);
    assert.equal(isValidRruleLocalDateTime("20230229T000000"), false);
    assert.equal(isValidRruleLocalDateTime("20260101T240000"), false);
    assert.equal(isValidRruleLocalDateTime("20260101"), false);
  });

  it("resolves a usable local IANA zone", () => {
    const timeZone = resolveLocalTimeZone();
    assert.ok(timeZone.length > 0);
    assert.equal(isValidIanaTimeZone(timeZone), true, `resolved zone "${timeZone}" must be IANA`);
  });
});

describe("metabolism module browser safety", () => {
  const sourceFiles = fs
    .readdirSync(METABOLISM_SOURCE_DIR)
    .filter((entry) => entry.endsWith(".ts"))
    .sort();

  it("ships the expected source files", () => {
    assert.ok(sourceFiles.includes("templates.ts"));
    assert.ok(sourceFiles.includes("validate.ts"));
    assert.ok(sourceFiles.includes("types.ts"));
  });

  it("never imports node:* or @deepseek-ai/* runtime modules and uses .js relative imports", () => {
    const forbiddenPatterns: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
      { label: "node: builtin imports", pattern: /from\s+["']node:[^"']+["']/ },
      { label: "@deepseek-ai runtime imports", pattern: /from\s+["']@deepseek-ai\/[^"']+["']/ },
      { label: "require() calls", pattern: /\brequire\s*\(/ },
    ];
    for (const fileName of sourceFiles) {
      const source = fs.readFileSync(path.join(METABOLISM_SOURCE_DIR, fileName), "utf8");
      for (const forbidden of forbiddenPatterns) {
        assert.equal(
          forbidden.pattern.test(source),
          false,
          `${fileName} must not contain ${forbidden.label}`,
        );
      }
      for (const match of source.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
        assert.ok(
          (match[1] ?? "").endsWith(".js"),
          `${fileName} relative import ${JSON.stringify(match[1])} must end in .js`,
        );
      }
    }
  });
});
