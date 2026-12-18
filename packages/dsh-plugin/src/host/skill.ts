/**
 * Bundled Turn-1 `wikiwiz` skill provider (`WOS-5`, `arch-dsh-plugin-contracts` §2.2).
 *
 * Registers an immutable packaged skill provider on the Host `ctx.skills` registry at
 * `BUNDLED_SKILL_RANK` (`600`) with `{ modelInvocable: true, userInvocable: true }`, serving
 * `skills/wikiwiz/SKILL.md` (strictly `< 7,500` characters, `WIKIWIZ_SKILL_MAX_CHARS`, so the
 * DSH `tool-result-pruner` never truncates loaded instructions).
 *
 * The Markdown is packaged content: it is read once, cached, and validated at activation time so a
 * missing or oversized skill fails plugin activation loudly instead of silently loading a
 * truncated protocol.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BUNDLED_SKILL_RANK,
  WIKIWIZ_SKILL_MAX_CHARS,
  WIKIWIZ_SKILL_NAME,
  WIKIWIZ_SKILL_PROVIDER_NAME,
} from "../contracts/dsh-sdk.js";
import type {
  DshDisposer,
  DshSkillCandidate,
  DshSkillDefinition,
  DshSkillDiscoveryOptions,
  DshSkillProvider,
  DshSkillProviderControl,
  DshSkillRegistry,
} from "../contracts/dsh-sdk.js";
import { assertNotAborted, internalError } from "@wikiwiz/runtime";

/** Package name used to anchor the walk-up from `import.meta.url` to the plugin root. */
export const WIKIWIZ_PACKAGE_NAME = "wikiwiz-dsh-plugin" as const;

/** Packaged skill Markdown path, relative to the plugin package root. */
export const WIKIWIZ_SKILL_RELATIVE_PATH = "skills/wikiwiz/SKILL.md" as const;

/** One-line registry description for the bundled skill candidate. */
export const WIKIWIZ_SKILL_DESCRIPTION =
  "Turn-1 WikiWiz pull-first protocol for WizOS sessions: search dense hits, read nodes at L0/L1, check active guardrails, capture live steering, and stage governance-safe proposals.";

/** Registry guidance describing when DSH should surface the skill to a model/human. */
export const WIKIWIZ_SKILL_WHEN_TO_USE =
  "At the start of every WizOS task before planning or editing code/wiki nodes, whenever you need canonical node context, before finishing a task that touched governed paths, and whenever a human states a durable ruling you must record without mutating human-ratified truth.";

/** Immutable packaged skill content plus its absolute on-disk path. */
export interface BundledWikiWizSkill {
  readonly path: string;
  readonly content: string;
}

let cachedSkill: BundledWikiWizSkill | undefined;

function readPackageName(directory: string): string | null {
  const manifestPath = path.join(directory, "package.json");
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object") {
      const name = (parsed as { name?: unknown }).name;
      if (typeof name === "string") {
        return name;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Walks up from `import.meta.url` until the plugin `package.json#name` matches. */
function findPackageRoot(startDirectory: string): string {
  let current = path.resolve(startDirectory);
  for (;;) {
    if (readPackageName(current) === WIKIWIZ_PACKAGE_NAME) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw internalError(
        `Unable to locate the ${WIKIWIZ_PACKAGE_NAME} package root by walking up from ${startDirectory}.`,
        { startDirectory, packageName: WIKIWIZ_PACKAGE_NAME },
      );
    }
    current = parent;
  }
}

/**
 * Loads and validates the packaged `skills/wikiwiz/SKILL.md` (cached: it is immutable content).
 *
 * Throws `INTERNAL_ERROR` when the file is missing, empty, or `>= WIKIWIZ_SKILL_MAX_CHARS`
 * (`7,500`), so activation fails loudly rather than shipping an oversized skill.
 */
export function loadBundledWikiWizSkill(): BundledWikiWizSkill {
  if (cachedSkill !== undefined) {
    return cachedSkill;
  }
  const packageRoot = findPackageRoot(path.dirname(fileURLToPath(import.meta.url)));
  const skillPath = path.join(packageRoot, ...WIKIWIZ_SKILL_RELATIVE_PATH.split("/"));
  let content: string;
  try {
    content = fs.readFileSync(skillPath, "utf8");
  } catch (error) {
    throw internalError(
      `The bundled wikiwiz skill Markdown is missing: ${skillPath}`,
      { skillPath, packageRoot, cause: error instanceof Error ? error.message : String(error) },
    );
  }
  if (content.trim().length === 0) {
    throw internalError(`The bundled wikiwiz skill Markdown is empty: ${skillPath}`, { skillPath });
  }
  if (content.length >= WIKIWIZ_SKILL_MAX_CHARS) {
    throw internalError(
      `The bundled wikiwiz skill Markdown is ${content.length} characters; it must stay strictly below the ${WIKIWIZ_SKILL_MAX_CHARS}-character budget so tool-result-pruner never truncates loaded instructions.`,
      { skillPath, characters: content.length, maxChars: WIKIWIZ_SKILL_MAX_CHARS },
    );
  }
  cachedSkill = { path: skillPath, content };
  return cachedSkill;
}

function buildCandidate(bundled: BundledWikiWizSkill): DshSkillCandidate<string> {
  return {
    name: WIKIWIZ_SKILL_NAME,
    description: WIKIWIZ_SKILL_DESCRIPTION,
    whenToUse: WIKIWIZ_SKILL_WHEN_TO_USE,
    invocation: { modelInvocable: true, userInvocable: true },
    source: "bundled",
    provider: WIKIWIZ_SKILL_PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    locator: bundled.path,
    path: bundled.path,
    resourceBase: { kind: "directory", path: path.dirname(bundled.path) },
    metadata: { characters: bundled.content.length },
  };
}

function buildDefinition(bundled: BundledWikiWizSkill): DshSkillDefinition {
  return {
    name: WIKIWIZ_SKILL_NAME,
    description: WIKIWIZ_SKILL_DESCRIPTION,
    whenToUse: WIKIWIZ_SKILL_WHEN_TO_USE,
    invocation: { modelInvocable: true, userInvocable: true },
    source: "bundled",
    provider: WIKIWIZ_SKILL_PROVIDER_NAME,
    content: bundled.content,
    resourceBase: { kind: "directory", path: path.dirname(bundled.path) },
    path: bundled.path,
    metadata: { characters: bundled.content.length },
  };
}

/** Locator returned by the bundled provider: the absolute `SKILL.md` path. */
export type WikiWizSkillLocator = string;

/**
 * Creates the immutable bundled `wikiwiz` skill provider.
 *
 * The packaged Markdown is validated eagerly, so both registration and any later discovery see a
 * skill that is guaranteed to exist and fit the pruner budget. `control.signal` (registry-level
 * disposal/refresh) and per-call discovery signals are both honored.
 */
export function createWikiWizSkillProvider(
  control?: DshSkillProviderControl,
): DshSkillProvider<WikiWizSkillLocator> {
  const candidate = buildCandidate(loadBundledWikiWizSkill());
  const assertActive = (signal?: AbortSignal): void => {
    assertNotAborted(control?.signal);
    assertNotAborted(signal);
  };

  return {
    name: WIKIWIZ_SKILL_PROVIDER_NAME,
    async list(
      options: DshSkillDiscoveryOptions,
    ): Promise<readonly DshSkillCandidate<WikiWizSkillLocator>[]> {
      assertActive(options.signal);
      return [candidate];
    },
    async get(
      requested: DshSkillCandidate<WikiWizSkillLocator>,
      options: DshSkillDiscoveryOptions,
    ): Promise<DshSkillDefinition | undefined> {
      assertActive(options.signal);
      if (requested.name !== WIKIWIZ_SKILL_NAME) {
        return undefined;
      }
      return buildDefinition(loadBundledWikiWizSkill());
    },
  };
}

/**
 * Registers the bundled `wikiwiz` skill provider on the Host `ctx.skills` registry and returns the
 * registry disposer. Validates the packaged Markdown first so activation fails loudly.
 */
export function registerWikiWizSkillProvider(skills: DshSkillRegistry): DshDisposer {
  // Eager validation: a missing/oversized SKILL.md must fail plugin activation, not discovery.
  loadBundledWikiWizSkill();
  return skills.registerProvider((control) => createWikiWizSkillProvider(control));
}
