/**
 * Defensive argument validation shared by the model-facing WikiWiz Host tools (`WOS-5`).
 *
 * DSH validates tool arguments against the registered `parameters` JSON Schema before calling
 * `execute`, but the four tool factories are also exercised directly (offline `node --test`
 * suites, future non-DSH callers). Every reader below therefore narrows `unknown` JSON into the
 * locked `src/contracts/rpc.ts` arg types and fails loudly with a structured
 * `VALIDATION_ERROR` (`422`) instead of silently coercing a malformed graph request.
 */

import { validationError } from "../errors.js";

/** Narrows arbitrary tool args to a plain JSON object. */
export function asArgsRecord(args: unknown, toolName: string): Record<string, unknown> {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw validationError(`${toolName} expects a JSON object of arguments`);
  }
  return args as Record<string, unknown>;
}

function hasValue(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined;
}

/** Reads a required, non-empty string argument (trimmed). */
export function readRequiredString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError(`${label} must be a non-empty string`);
  }
  return value.trim();
}

/** Reads an optional non-empty string argument; blank strings are treated as absent. */
export function readOptionalString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "string") {
    throw validationError(`${label} must be a string when provided`);
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** Reads an optional boolean argument. */
export function readOptionalBoolean(
  record: Record<string, unknown>,
  key: string,
  label: string,
): boolean | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "boolean") {
    throw validationError(`${label} must be a boolean when provided`);
  }
  return value;
}

/** Reads an optional integer argument constrained to `[min, max]`. */
export function readOptionalInteger(
  record: Record<string, unknown>,
  key: string,
  label: string,
  min: number,
  max: number,
): number | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw validationError(`${label} must be an integer when provided`);
  }
  if (value < min || value > max) {
    throw validationError(`${label} must be between ${min} and ${max} (received ${value})`);
  }
  return value;
}

/** Reads an optional finite number argument constrained to `[min, max]`. */
export function readOptionalNumber(
  record: Record<string, unknown>,
  key: string,
  label: string,
  min: number,
  max: number,
): number | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw validationError(`${label} must be a finite number when provided`);
  }
  if (value < min || value > max) {
    throw validationError(`${label} must be between ${min} and ${max} (received ${value})`);
  }
  return value;
}

/** Reads an optional string argument constrained to a known literal set. */
export function readOptionalEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  label: string,
  allowed: readonly T[],
): T | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw validationError(
      `${label} must be one of ${allowed.join(", ")} (received ${JSON.stringify(value)})`,
    );
  }
  return value as T;
}

/** Reads a required string argument constrained to a known literal set. */
export function readRequiredEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  label: string,
  allowed: readonly T[],
): T {
  const value = readOptionalEnum(record, key, label, allowed);
  if (value === undefined) {
    throw validationError(`${label} is required`);
  }
  return value;
}

/**
 * Reads a required array of non-empty strings (order preserved, entries trimmed).
 */
export function readRequiredStringArray(
  record: Record<string, unknown>,
  key: string,
  label: string,
  options: { readonly minItems?: number } = {},
): readonly string[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw validationError(`${label} must be an array of strings`);
  }
  const items: string[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw validationError(`${label}[${index}] must be a non-empty string`);
    }
    items.push(item.trim());
  }
  const minItems = options.minItems ?? 1;
  if (items.length < minItems) {
    throw validationError(`${label} must contain at least ${minItems} entr${minItems === 1 ? "y" : "ies"}`);
  }
  return items;
}

/** Reads an optional array of non-empty strings (order preserved, entries trimmed). */
export function readOptionalStringArray(
  record: Record<string, unknown>,
  key: string,
  label: string,
): readonly string[] | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (!Array.isArray(value)) {
    throw validationError(`${label} must be an array of strings when provided`);
  }
  const items: string[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw validationError(`${label}[${index}] must be a non-empty string`);
    }
    items.push(item.trim());
  }
  return items;
}

/** Reads an optional array of plain JSON objects (provenance refs, structured patches). */
export function readOptionalObjectArray(
  record: Record<string, unknown>,
  key: string,
  label: string,
): readonly Record<string, unknown>[] | undefined {
  if (!hasValue(record, key)) {
    return undefined;
  }
  const value = record[key];
  if (!Array.isArray(value)) {
    throw validationError(`${label} must be an array of objects when provided`);
  }
  return value.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw validationError(`${label}[${index}] must be a plain object`);
    }
    return item as Record<string, unknown>;
  });
}

/** Reads a required plain JSON object argument. */
export function readRequiredObject(
  record: Record<string, unknown>,
  key: string,
  label: string,
): Record<string, unknown> {
  const value = record[key];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw validationError(`${label} must be a plain object`);
  }
  return value as Record<string, unknown>;
}
