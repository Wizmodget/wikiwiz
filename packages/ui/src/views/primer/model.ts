/**
 * Governed Narrative `Home` Derivations (`src/client/views/primer/model.ts`, `D009`, `WOS-59` / `WOS-60`).
 *
 * The legacy `Start here` primer model (vision lead summary, ratified decision rows, reading-path
 * cards, and shipped/in-progress counters) is retired: `wiki/home.md` now carries that story as
 * canonical Markdown rendered by `HomeView`.
 *
 * Sprint 8 adds guided existing-project onboarding derivations for uninitialized folders
 * (`D011`, `WOS-72` / `WOS-76`):
 * - `resolveOnboardingProjectName` names the folder in *Set up WikiWiz for <project>*.
 * - `summarizeOnboardingSources` folds the secret-safe scan into human-readable count chips.
 * - `resolveOnboardingModelDisclosure` reports the active model (or the honest offline template).
 *
 * Everything here is deterministic and side-effect free so it runs identically inside the
 * browser bundle and the offline `node --test` suites.
 */

import type {
  OnboardingPreviewResult,
  OnboardingSourceKind,
  TelemetryCatchUpResult,
  WikiWizAiModelOption,
  WikiWizAiModelSelection,
  WikiWizAiSettings,
} from "../../contracts.js";
import { countActionableProposals } from "../catchup/model.js";

/**
 * Resolves the unread count for `Home`'s quiet review link (`D007`, `WOS-48`): the explicit prop
 * wins, then the count of fresh human-reviewable proposals in `telemetry.catchUp`, then zero. Raw
 * context misses and `stale-base` Harvester drafts never inflate this number.
 */
export function resolvePrimerUnreadCount(
  unreadCatchUpCount: number | undefined,
  catchUpData: TelemetryCatchUpResult | null | undefined,
): number {
  if (typeof unreadCatchUpCount === "number" && Number.isFinite(unreadCatchUpCount)) {
    return Math.max(0, Math.trunc(unreadCatchUpCount));
  }
  return countActionableProposals(catchUpData);
}

// ---------------------------------------------------------------------------
// Guided existing-project onboarding (`D011`, `WOS-72` / `WOS-76`)
// ---------------------------------------------------------------------------

/**
 * Chip order and grouping for the discovered-sources summary. `readme` and `agent-guide` come first
 * because they are the highest-signal orientation files, then documentation, decisions, manifests.
 */
export const ONBOARDING_SOURCE_CHIP_ORDER: readonly OnboardingSourceKind[] = [
  "readme",
  "agent-guide",
  "doc",
  "adr",
  "manifest",
] as const;

export interface OnboardingSourceChip {
  readonly kind: OnboardingSourceKind;
  readonly count: number;
}

/**
 * Folds the preview's `sources` into one chip per kind, dropping empty kinds and preserving the
 * canonical chip order, so `Home` shows `README 1 · Docs 4 · Manifests 2` instead of raw globs,
 * paths, or byte counts (`D011`).
 */
export function summarizeOnboardingSources(
  preview: OnboardingPreviewResult | null | undefined,
): readonly OnboardingSourceChip[] {
  const sources = preview?.sources;
  if (!Array.isArray(sources) || sources.length === 0) {
    return [];
  }
  const counts = new Map<OnboardingSourceKind, number>();
  for (const source of sources) {
    const kind = source?.kind;
    if (!kind || !ONBOARDING_SOURCE_CHIP_ORDER.includes(kind)) {
      continue;
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const chips: OnboardingSourceChip[] = [];
  for (const kind of ONBOARDING_SOURCE_CHIP_ORDER) {
    const count = counts.get(kind) ?? 0;
    if (count > 0) {
      chips.push({ kind, count });
    }
  }
  return chips;
}

/**
 * Humanizes a folder basename for `D022` §4 (`onboarding_default_name_from_folder_basename: true`,
 * `onboarding_ignores_package_json_name: true`): replaces `-` and `_` with spaces and capitalizes
 * words while preserving intentional internal casing (e.g. `customer-portal` -> `Customer Portal`,
 * `WikiWiz` -> `WikiWiz`).
 */
export function humanizeFolderBasename(folderPathOrName: string | null | undefined): string {
  if (typeof folderPathOrName !== "string") {
    return "";
  }
  const cleanPath = folderPathOrName.trim().replace(/[\\/]+$/u, "");
  if (cleanPath.length === 0) {
    return "";
  }
  const segments = cleanPath.split(/[\\/]+/u).filter((segment) => segment.length > 0);
  const basename = segments.at(-1) ?? "";
  if (basename.length === 0) {
    return "";
  }
  const words = basename.split(/[-_\s]+/u).filter((word) => word.length > 0);
  return words
    .map((word) => {
      if (/[A-Z]/u.test(word.slice(1))) {
        return word;
      }
      return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
    })
    .join(" ");
}

/**
 * Resolves the editable default project name for `D022` §4 onboarding: strictly derives from
 * `humanizedFolderName` or the folder basename, never overridden by `package.json` `name`.
 */
export function resolveOnboardingEditableProjectName(
  preview: OnboardingPreviewResult | null | undefined,
  workspacePath?: string | null,
): string {
  const explicitHumanized =
    typeof preview?.humanizedFolderName === "string"
      ? preview.humanizedFolderName.trim()
      : "";
  if (explicitHumanized.length > 0) {
    return explicitHumanized;
  }
  const fromPath = humanizeFolderBasename(preview?.workspacePath || workspacePath);
  if (fromPath.length > 0) {
    return fromPath;
  }
  const declared = typeof preview?.projectName === "string" ? preview.projectName.trim() : "";
  return declared;
}

/**
 * Human project name for the onboarding card title: the Host's derived `projectName` wins, then
 * the trailing segment of `workspacePath`, else `""` so the caller can render a name-free title.
 */
export function resolveOnboardingProjectName(
  preview: OnboardingPreviewResult | null | undefined,
  workspacePath?: string | null,
): string {
  const explicitHumanized =
    typeof preview?.humanizedFolderName === "string"
      ? preview.humanizedFolderName.trim()
      : "";
  if (explicitHumanized.length > 0) {
    return explicitHumanized;
  }
  const declared = typeof preview?.projectName === "string" ? preview.projectName.trim() : "";
  if (declared.length > 0) {
    return declared;
  }
  const cleanPath = typeof workspacePath === "string" ? workspacePath.replace(/[\\/]+$/u, "") : "";
  if (cleanPath.length === 0) {
    return "";
  }
  const segments = cleanPath.split(/[\\/]+/u).filter((segment) => segment.length > 0);
  return segments.length > 0 ? (segments[segments.length - 1] ?? "") : "";
}

/** Count of recent project history entries surfaced by `onboarding.preview` (gracefully `0` outside Git). */
export function countOnboardingCommits(
  preview: OnboardingPreviewResult | null | undefined,
): number {
  const subjects = preview?.recentCommitSubjects;
  return Array.isArray(subjects) ? subjects.length : 0;
}

/**
 * Returns `true` when an uninitialized folder has no pre-existing project signals and should
 * automatically start as a clean, ready-to-use empty knowledge base (`D016`, `WOS-115` / `WOS-117`).
 */
export function shouldAutoStartEmptyOnboarding(
  preview: OnboardingPreviewResult | null | undefined,
): boolean {
  if (!preview) {
    return false;
  }
  if (typeof preview.hasExistingProjectSignals === "boolean") {
    return preview.hasExistingProjectSignals === false;
  }
  return preview.recommendedMode === "empty-vault";
}

export interface OnboardingModelDisclosure {
  /** Friendly model name (e.g. `DeepSeek Chat`) when a live route exists, else `""`. */
  readonly modelLabel: string;
  /** `true` when no LLM route is active and the deterministic offline template will be used. */
  readonly offline: boolean;
}

/**
 * Resolves the transparent AI-model disclosure shown *before* any token is spent (`D010`, `D011`).
 * An inactive route is reported honestly as the deterministic offline template rather than as a
 * blank or fake model name.
 */
export function resolveOnboardingModelDisclosure(
  settings: WikiWizAiSettings | null | undefined,
): OnboardingModelDisclosure {
  const effective = settings?.effectiveModel ?? null;
  if (!effective) {
    return { modelLabel: "", offline: true };
  }
  const available = settings?.availableModels ?? [];
  const matched = available.find(
    (option) => option.provider === effective.provider && option.model === effective.model,
  );
  const modelName = typeof matched?.modelName === "string" ? matched.modelName.trim() : "";
  const rawModel = typeof effective.model === "string" ? effective.model.trim() : "";
  const modelLabel = modelName.length > 0 ? modelName : rawModel;
  if (modelLabel.length === 0) {
    return { modelLabel: "", offline: true };
  }
  return { modelLabel, offline: false };
}

function scoreStarterModel(option: WikiWizAiModelOption): number {
  const label = `${option.model} ${option.modelName}`.toLowerCase();
  let score = 0;
  if (/(?:opus|pro|max|ultra|frontier|sonnet-4|gpt-5|gemini-2\.5-pro|gemini-3|o3|o1)/u.test(label)) {
    score += 40;
  }
  if (/(?:sonnet|reasoner|r1|large|4o|plus)/u.test(label)) {
    score += 20;
  }
  if (/(?:mini|nano|haiku|lite|small|8b|7b|3b)/u.test(label)) {
    score -= 25;
  } else if (/(?:flash)/u.test(label)) {
    score -= 10;
  }
  return score;
}

/**
 * Returns the candidate starter-draft models exposed by `onboarding.preview` (`D022` §4).
 */
export function resolveOnboardingAvailableStarterModels(
  preview: OnboardingPreviewResult | null | undefined,
): readonly WikiWizAiModelOption[] {
  if (!preview) {
    return [];
  }
  if (Array.isArray(preview.availableStarterModels) && preview.availableStarterModels.length > 0) {
    return preview.availableStarterModels;
  }
  return preview.aiSettings?.availableModels ?? [];
}

/**
 * Selects the default starter-draft model (`onboarding_model_selector_defaults_best_available: true`):
 * prefers `preview.recommendedStarterModelId`, otherwise the highest-ranked available model,
 * otherwise `effectiveModel.model`, or `null` when offline/rules-only.
 */
export function resolveOnboardingDefaultStarterModelId(
  preview: OnboardingPreviewResult | null | undefined,
): string | null {
  if (!preview) {
    return null;
  }
  const available = resolveOnboardingAvailableStarterModels(preview);
  const recommended =
    typeof preview.recommendedStarterModelId === "string"
      ? preview.recommendedStarterModelId.trim()
      : "";
  if (recommended.length > 0) {
    const matched = available.find(
      (option) =>
        option.model === recommended ||
        `${option.provider}/${option.model}` === recommended ||
        `${option.provider}:${option.model}` === recommended,
    );
    if (matched) {
      return matched.model;
    }
    if (available.length === 0) {
      return recommended;
    }
  }
  if (available.length > 0) {
    const effective: WikiWizAiModelSelection | null = preview.aiSettings?.effectiveModel ?? null;
    let best = available[0]!;
    let bestScore = scoreStarterModel(best);
    for (let i = 1; i < available.length; i += 1) {
      const candidate = available[i]!;
      const score = scoreStarterModel(candidate);
      if (
        score > bestScore ||
        (score === bestScore &&
          effective !== null &&
          candidate.provider === effective.provider &&
          candidate.model === effective.model)
      ) {
        best = candidate;
        bestScore = score;
      }
    }
    return best.model;
  }
  const fallbackModel = preview.aiSettings?.effectiveModel?.model?.trim();
  return fallbackModel && fallbackModel.length > 0 ? fallbackModel : null;
}
