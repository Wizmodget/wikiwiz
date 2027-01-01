/**
 * Pluggable LLM synthesis layer (`D013`, `WOS-87`).
 *
 * The runtime never owns a model transport. A harness supplies a {@link WikiWizLlmAdapter} — DSH
 * wraps `ctx.llm`, Code-OSS wraps `vscode.lm`, a headless MCP run supplies
 * `createNoopLlmAdapter()` — and every synthesis helper here degrades to `null` when no route is
 * available, so callers fall back to deterministic `passages-only` / rule-based output instead of
 * fabricating an answer.
 *
 * Responsibilities:
 * 1. **Prompt-driven synthesis.** Drive one locked prompt (`WOS-33`) through the adapter and parse
 *    the response against the locked schema (`buildProjectOnboardingPrompt`,
 *    `buildHomeBootstrapPrompt`, `buildAskCitedPrompt`, `buildProseSimplifyPrompt`).
 * 2. **Route decoration.** `withEffectiveRoute` re-reads the live `ai.settings` background model on
 *    every completion, so a sidebar model change applies without restarting the host.
 * 3. **Harvester curation.** Wrap the deterministic `DeterministicRuleSynthesizer` with the
 *    Harvester candidate-filter prompt so scheduled `Economy` harvests can reject changelog noise
 *    and re-word kept proposals in plain English.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DeterministicRuleSynthesizer } from "@wikiwiz/core";
import type {
  HarvesterSynthesizerContract,
  ProposalSubmission,
  ScopeSelector,
} from "@wikiwiz/core";

import {
  createNoopLlmAdapter,
} from "./contracts.js";
import type {
  AiCredentialStatus,
  AiGlobalSettings,
  AiPlaneCapabilities,
  BackgroundAiSource,
  BuiltLlmPrompt,
  WikiWizAiModelSelection,
  WikiWizLlmAdapter,
  WikiWizLlmCompleteOptions,
  WikiWizLlmRoute,
} from "./contracts.js";
import type { CredentialVault } from "./credential-vault.js";
import {
  BYOK_DEFAULT_BASE_URLS,
  createByokLlmAdapter,
  mapApiKeyProviderToByokProvider,
  normalizeByokLlmConfig,
} from "./distill/llm-adapter.js";
import {
  buildHarvesterCandidateFilterPrompt,
  buildHarvesterHomeStoryUpdatePrompt,
  buildHomeBootstrapPrompt,
  buildProjectOnboardingPrompt,
  parseHarvesterCandidateFilterOutput,
  parseHarvesterHomeStoryUpdateOutput,
  parseHomeBootstrapLlmOutput,
  parseProjectOnboardingLlmOutput,
} from "./prompts.js";
import type {
  BuildHarvesterHomeStoryUpdatePromptInput,
  BuildHomeBootstrapPromptInput,
  BuildProjectOnboardingPromptInput,
  HarvesterCandidateDigest,
  ParseHarvesterHomeStoryUpdateOptions,
  ParseHomeMarkdownOptions,
  ParseProjectOnboardingOptions,
  ParsedHarvesterHomeStoryUpdateOutput,
  ParsedProjectOnboardingStarterPack,
} from "./prompts.js";

// The adapter seam is declared once, in the locked contracts barrel; re-exported here because this
// module is every synthesis handler's import site.
export type {
  BuiltLlmPrompt,
  WikiWizAiModelSelection,
  WikiWizLlmAdapter,
  WikiWizLlmCompleteOptions,
  WikiWizLlmRoute,
} from "./contracts.js";

/**
 * Normalizes one `(provider, model, reasoningEffort?)` selection.
 *
 * Returns `undefined` when either half of the route is missing or blank, so a caller can treat an
 * unparseable host selection as "no preference" and fall back to the adapter's own default route.
 */
export function resolvePreferredModelSelection(
  selection: Readonly<WikiWizAiModelSelection> | undefined,
): Readonly<WikiWizAiModelSelection> | undefined {
  if (selection === undefined) {
    return undefined;
  }
  const provider = typeof selection.provider === "string" ? selection.provider.trim() : "";
  const model = typeof selection.model === "string" ? selection.model.trim() : "";
  if (provider.length === 0 || model.length === 0) {
    return undefined;
  }
  return {
    provider,
    model,
    ...(typeof selection.reasoningEffort === "string" && selection.reasoningEffort.trim().length > 0
      ? { reasoningEffort: selection.reasoningEffort.trim() }
      : {}),
  };
}

/**
 * A `WikiWizLlmAdapter` with no provider route: every completion returns `null`.
 *
 * Alias of the locked `createNoopLlmAdapter()` kept for callers that read as "offline host".
 */
export function createOfflineLlmAdapter(): WikiWizLlmAdapter {
  return {
    isAvailable: () => false,
    resolveRoute: async () => null,
    complete: async () => null,
  };
}

/**
 * Decorates an adapter with the `D010` background-model override (`WOS-64`).
 *
 * `resolveRoute` re-reads the live `ai.settings` state on every completion, so flipping the
 * sidebar's `Background AI model` (or clearing it back to `Follow DSH default`) takes effect on the
 * next call with no Host restart. An explicit per-call `options.route` still wins, keeping
 * `metabolism.runNow` and test overrides deterministic.
 */
export function withEffectiveRoute(
  adapter: WikiWizLlmAdapter,
  resolveRoute: () => Promise<Readonly<WikiWizLlmRoute> | null>,
): WikiWizLlmAdapter {
  return {
    isAvailable: () => adapter.isAvailable(),
    resolveRoute: (preferred) => adapter.resolveRoute(preferred),
    async complete(prompt, options = {}) {
      let route = options.route;
      if (route === undefined) {
        try {
          route = (await resolveRoute()) ?? undefined;
        } catch {
          route = undefined;
        }
      }
      return adapter.complete(prompt, { ...options, route });
    },
  };
}

// ============================================================================
// Guided brownfield onboarding starter pack (`D011`, `WOS-74`)
// ============================================================================

/** Prompt-validation options applied to a synthesized brownfield starter pack. */
export interface ProjectOnboardingSynthesisOptions extends ParseProjectOnboardingOptions {
  readonly signal?: AbortSignal;
}

/**
 * Drafts the curated starter pack (`wiki/home.md` + `3..6` companion documents) through `ctx.llm`
 * (`D011`, `D009`, `D010`).
 *
 * Returns `null` when no provider route is active, the stream fails, or the model output violates
 * the locked `parseProjectOnboardingLlmOutput` schema (companion count/type, `wiki/home.md` section
 * and word bounds, `[[wikilink]]` targets, Two-Horizon sprint/ticket leakage, em dashes, or an
 * incomplete 4-part `ProposalHumanBrief`) so `onboarding.run` falls back honestly to
 * `buildDeterministicOnboardingStarterPack`.
 *
 * `buildProjectOnboardingPrompt` re-screens every source path through
 * `isOnboardingSecretOrExcludedPath`, so a `.env` file can never reach this prompt even if a caller
 * passes one in.
 */
export async function synthesizeProjectOnboardingStarterPack(
  adapter: WikiWizLlmAdapter,
  input: BuildProjectOnboardingPromptInput,
  options: ProjectOnboardingSynthesisOptions = {},
): Promise<ParsedProjectOnboardingStarterPack | null> {
  if (!adapter.isAvailable()) {
    return null;
  }
  const prompt = buildProjectOnboardingPrompt(input);
  const raw = await adapter.complete(prompt, {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (raw === null) {
    return null;
  }
  const { signal: _signal, ...parseOptions } = options;
  return parseProjectOnboardingLlmOutput(raw, parseOptions);
}

// ============================================================================
// Governed `Home` (`wiki/home.md`) synthesis (`D009`, `WOS-58`)
// ============================================================================

/** Canonical prompt-validation options applied to the synthesized `wiki/home.md` draft. */
export interface HomeBootstrapSynthesisOptions {
  /** Every canonical vault node id: any other `[[wikilink]]` target is de-linked. */
  readonly validNodeIds?: readonly string[];
  readonly defaultOwners?: readonly string[];
  readonly defaultScopes?: readonly ScopeSelector[];
  /** Canonical ids the drafted `Home` story should declare as `links.derives-from`. */
  readonly derivesFromIds?: readonly string[];
  /** Maximum Markdown body word count (defaults to `350`, clamped `120..350` per `D009`). */
  readonly maxWords?: number;
  readonly signal?: AbortSignal;
}

function toParseHomeMarkdownOptions(
  options: HomeBootstrapSynthesisOptions,
): ParseHomeMarkdownOptions {
  return {
    ...(options.validNodeIds !== undefined
      ? { validNodeIds: new Set(options.validNodeIds) }
      : {}),
    ...(options.defaultOwners !== undefined ? { defaultOwners: options.defaultOwners } : {}),
    ...(options.defaultScopes !== undefined ? { defaultScopes: options.defaultScopes } : {}),
    ...(options.derivesFromIds !== undefined ? { derivesFromIds: options.derivesFromIds } : {}),
    ...(options.maxWords !== undefined ? { maxWords: options.maxWords } : {}),
  };
}

/**
 * Drafts one canonical `wiki/home.md` document through `ctx.llm` (`WOS-58`, `D009`).
 *
 * Returns `null` when no provider route is active, the stream fails, or the model's output
 * violates the locked schema (missing one of the four `##` sections, over `350` words, invalid
 * `[[wikilink]]` targets, or Two-Horizon sprint/ticket leakage) so callers fall back honestly to
 * the deterministic 4-section template.
 */
export async function synthesizeHomeBootstrapDraft(
  adapter: WikiWizLlmAdapter,
  input: BuildHomeBootstrapPromptInput,
  options: HomeBootstrapSynthesisOptions = {},
): Promise<string | null> {
  if (!adapter.isAvailable()) {
    return null;
  }
  const prompt = buildHomeBootstrapPrompt(input);
  const raw = await adapter.complete(prompt, {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (raw === null) {
    return null;
  }
  return parseHomeBootstrapLlmOutput(raw, toParseHomeMarkdownOptions(options));
}

/** Prompt-validation options applied to a synthesized `wiki/home.md` story update. */
export interface HarvesterHomeStorySynthesisOptions
  extends ParseHarvesterHomeStoryUpdateOptions {
  readonly signal?: AbortSignal;
}

/**
 * Asks the Story Steward model whether newly completed work or newly ratified/shipped canonical
 * documents render `wiki/home.md` stale, returning one coalesced `patch-node` proposal body or an
 * explicit no-update decision (`WOS-58`, `D009`).
 *
 * Returns `null` when no route is active, the stream fails, or the response is malformed /
 * violates the Two-Horizon PM seam, so the Harvester simply stages nothing.
 */
export async function synthesizeHarvesterHomeStoryUpdate(
  adapter: WikiWizLlmAdapter,
  input: BuildHarvesterHomeStoryUpdatePromptInput,
  options: HarvesterHomeStorySynthesisOptions = {},
): Promise<ParsedHarvesterHomeStoryUpdateOutput | null> {
  if (!adapter.isAvailable()) {
    return null;
  }
  const prompt = buildHarvesterHomeStoryUpdatePrompt(input);
  const raw = await adapter.complete(prompt, {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (raw === null) {
    return null;
  }

  const { signal: _signal, ...parseOptions } = options;
  return parseHarvesterHomeStoryUpdateOutput(raw, parseOptions);
}

// ============================================================================
// Harvester curation: `ctx.llm`-backed `HarvesterSynthesizerContract` (`WOS-34`)
// ============================================================================

const HARVESTER_LLM_SYNTHESIZER_ID = "wikiwiz-llm-candidate-filter-v1" as const;
const HARVESTER_EXCERPT_MAX_CHARS = 320;
const HARVESTER_TITLE_MAX_CHARS = 120;
const HARVESTER_SUMMARY_MAX_CHARS = 400;

/** Strips a leading YAML frontmatter fence from a proposed Markdown document. */
function stripFrontmatter(markdown: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u.exec(markdown);
  return match === null ? markdown : markdown.slice(match[0].length);
}

function proposalTitle(proposal: ProposalSubmission): string {
  const headingMatch = /^#{1,2}\s+(.+)$/mu.exec(proposal.proposedMarkdown);
  if (headingMatch?.[1] !== undefined) {
    const heading = headingMatch[1].trim();
    if (heading.length > 0) {
      return heading.slice(0, HARVESTER_TITLE_MAX_CHARS);
    }
  }
  return proposal.targetNodeId;
}

function proposalExcerpt(proposal: ProposalSubmission): string {
  const body = stripFrontmatter(proposal.proposedMarkdown).trim();
  const paragraphs = body
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0 && !paragraph.startsWith("#"));
  const excerpt = paragraphs[0] ?? body;
  return excerpt.replace(/\s+/gu, " ").trim().slice(0, HARVESTER_EXCERPT_MAX_CHARS);
}

/** Stable per-proposal id used to key LLM keep/reject decisions. */
export function harvesterCandidateId(proposal: ProposalSubmission): string {
  return `${proposal.operation}:${proposal.targetNodeId}`;
}

function toHarvesterDigest(proposal: ProposalSubmission): HarvesterCandidateDigest {
  return {
    candidateId: harvesterCandidateId(proposal),
    operation: proposal.operation,
    candidateNodeType: proposal.candidateNodeType,
    title: proposalTitle(proposal),
    rationale: proposal.rationale.replace(/\s+/gu, " ").trim().slice(0, 300),
    scopes: proposal.scopes ?? [],
    excerpt: proposalExcerpt(proposal),
  };
}

export interface CreateLlmHarvesterSynthesizerOptions {
  readonly adapter: WikiWizLlmAdapter;
  /** Deterministic candidate extractor to curate (defaults to `DeterministicRuleSynthesizer`). */
  readonly fallback?: HarvesterSynthesizerContract;
}

/**
 * Wraps the deterministic rule extractor with the WOS-33 Harvester candidate-filter prompt.
 *
 * Replay-safety contract:
 * - Candidates the model never mentions are **kept** (no opinion is not a rejection).
 * - Candidates the model explicitly rejects (`keep: false`) are dropped.
 * - `plainSummary` replaces the rationale for accepted candidates; `plainTitle` is recorded in
 *   `structuredPatch.harvesterPlainTitle` and never rewrites the proposed Markdown body.
 * - Any transport/parse failure returns the untouched deterministic candidates.
 */
export function createLlmHarvesterSynthesizer(
  options: CreateLlmHarvesterSynthesizerOptions,
): HarvesterSynthesizerContract {
  const fallback = options.fallback ?? new DeterministicRuleSynthesizer();

  return {
    synthesizerId: HARVESTER_LLM_SYNTHESIZER_ID,
    async synthesizeProposals(bundle, context) {
      const deterministic = await fallback.synthesizeProposals(bundle, context);
      if (deterministic.length === 0 || !options.adapter.isAvailable()) {
        return deterministic;
      }

      const digests = deterministic.map(toHarvesterDigest);
      const prompt = buildHarvesterCandidateFilterPrompt({
        workspaceId: bundle.workspaceId,
        candidates: digests,
        existingNodeTitles: context.existingNodes.map((node) => node.title),
        maxProposals: context.maxProposals,
      });

      const raw = await options.adapter.complete(prompt, {
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
      });
      if (raw === null) {
        return deterministic;
      }

      const decisions = parseHarvesterCandidateFilterOutput(
        raw,
        new Set(digests.map((digest) => digest.candidateId)),
      );
      if (decisions === null) {
        return deterministic;
      }

      const byCandidateId = new Map(decisions.map((decision) => [decision.candidateId, decision]));
      const curated: ProposalSubmission[] = [];
      for (const proposal of deterministic) {
        const decision = byCandidateId.get(harvesterCandidateId(proposal));
        if (decision !== undefined && !decision.keep) {
          continue;
        }
        if (decision === undefined) {
          curated.push(proposal);
          continue;
        }
        const plainSummary =
          typeof decision.plainSummary === "string" ? decision.plainSummary.trim() : "";
        const plainTitle =
          typeof decision.plainTitle === "string" ? decision.plainTitle.trim() : "";
        curated.push({
          ...proposal,
          ...(plainSummary.length > 0
            ? { rationale: plainSummary.slice(0, HARVESTER_SUMMARY_MAX_CHARS) }
            : {}),
          ...(plainTitle.length > 0
            ? {
                structuredPatch: {
                  ...(proposal.structuredPatch ?? {}),
                  harvesterPlainTitle: plainTitle.slice(0, HARVESTER_TITLE_MAX_CHARS),
                },
              }
            : {}),
        });
      }

      const bounded = Math.max(1, Math.trunc(context.maxProposals));
      return curated.slice(0, bounded);
    },
  };
}

// ============================================================================
// Two-Plane Harness-Native Background AI & Headless Host-Agent Reuse (`D023`)
// ============================================================================

export type HostAgentCliKind = "claude-code" | "codex" | "cursor" | "antigravity";

export interface HostAgentCliSpec {
  readonly kind: HostAgentCliKind;
  readonly binary: string;
  readonly args: readonly string[];
  readonly label: string;
}

export const HOST_AGENT_CLI_SPECS: readonly HostAgentCliSpec[] = [
  {
    kind: "claude-code",
    binary: "claude",
    args: ["-p", "--output-format", "json"],
    label: "Claude Code (claude -p)",
  },
  {
    kind: "codex",
    binary: "codex",
    args: ["exec", "--json", "-"],
    label: "Codex CLI (codex exec)",
  },
  {
    kind: "cursor",
    binary: "cursor-agent",
    args: ["-p"],
    label: "Cursor CLI (cursor-agent -p)",
  },
  {
    kind: "antigravity",
    binary: "agy",
    args: ["-p"],
    label: "Antigravity CLI (agy -p)",
  },
] as const;

export interface HostAgentCommandInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface HostAgentCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type HostAgentCommandRunner = (
  input: HostAgentCommandInput,
) => Promise<HostAgentCommandResult>;

const HOST_AGENT_ADAPTERS = new WeakSet<WikiWizLlmAdapter>();

/** Returns `true` when `adapter` is a Plane A host-agent runner that Plane B must never invoke. */
export function isHostAgentLlmAdapter(adapter: WikiWizLlmAdapter | undefined): boolean {
  return adapter !== undefined && HOST_AGENT_ADAPTERS.has(adapter);
}

/**
 * Environment sentinel passed to Plane A headless host-agent CLI subprocesses (`claude -p`,
 * `codex exec`, `cursor-agent -p`, `agy -p`) so WikiWiz hooks and background auto-sweepers
 * immediately no-op inside spawned Sweeper workers and never recurse (`D023` §6).
 */
export const WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR = "WIKIWIZ_SWEEP_SUBPROCESS" as const;

/** Returns `true` when the current process is executing inside a spawned WikiWiz Sweeper worker. */
export function isWikiWizSweepSubprocess(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR];
  if (typeof raw !== "string") {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function collectBinarySearchDirs(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  includeStandardGuiBins: boolean,
): readonly string[] {
  const pathValue = env["PATH"] ?? env["Path"] ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = pathValue
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);

  if (includeStandardGuiBins && dirs.length > 0 && platform !== "win32") {
    const home = (env["HOME"] ?? "").trim();
    const extras = [
      ...(home.length > 0
        ? [path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin")]
        : []),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ];
    for (const extra of extras) {
      if (!dirs.includes(extra)) {
        dirs.push(extra);
      }
    }
  }
  return dirs;
}

/**
 * Resolves the absolute executable path of `binary` on `PATH` (and optional Unix GUI fallback
 * dirs when `includeStandardGuiBins: true`) with zero subprocess spawns and zero network calls.
 */
export function resolveBinaryPath(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  options: { readonly includeStandardGuiBins?: boolean } = {},
): string | null {
  const dirs = collectBinarySearchDirs(env, platform, options.includeStandardGuiBins === true);
  if (dirs.length === 0) {
    return null;
  }
  const extensions =
    platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((ext) => ext.trim().toLowerCase())
          .filter((ext) => ext.length > 0)
      : [""];

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate =
        platform === "win32" && !binary.toLowerCase().endsWith(ext)
          ? path.join(dir, `${binary}${ext}`)
          : path.join(dir, binary);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) {
          continue;
        }
        if (platform !== "win32") {
          fs.accessSync(candidate, fs.constants.X_OK);
        }
        return candidate;
      } catch {
        // Keep scanning search directories.
      }
    }
  }
  return null;
}

/** Checks `PATH` without spawning subprocesses or touching the network (`D014` / `D023`). */
export function isBinaryOnPath(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return resolveBinaryPath(binary, env, platform) !== null;
}

export interface DetectHostAgentCliOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly preferredKind?: HostAgentCliKind;
  readonly commandExists?: (binary: string) => boolean;
  /** Also check standard macOS/Linux GUI fallback bins (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`). */
  readonly includeStandardGuiBins?: boolean;
}

/**
 * Detects an available headless host-agent CLI (`claude -p`, `codex exec`, `cursor-agent -p`,
 * `agy -p`) using zero network calls and zero spawned subprocesses.
 */
export function detectAvailableHostAgentCli(
  options: DetectHostAgentCliOptions = {},
): HostAgentCliSpec | null {
  const env = options.env ?? process.env;
  if (options.commandExists === undefined && env["WIKIWIZ_DISABLE_HOST_AGENT_CLI"] === "1") {
    return null;
  }
  const platform = options.platform ?? process.platform;
  const exists =
    options.commandExists ??
    ((bin: string) =>
      resolveBinaryPath(bin, env, platform, {
        includeStandardGuiBins: options.includeStandardGuiBins === true,
      }) !== null);

  const ordered =
    options.preferredKind !== undefined
      ? [
          ...HOST_AGENT_CLI_SPECS.filter((spec) => spec.kind === options.preferredKind),
          ...HOST_AGENT_CLI_SPECS.filter((spec) => spec.kind !== options.preferredKind),
        ]
      : HOST_AGENT_CLI_SPECS;

  for (const spec of ordered) {
    if (exists(spec.binary)) {
      return spec;
    }
  }
  return null;
}

function defaultHostAgentCommandRunner(
  input: HostAgentCommandInput,
): Promise<HostAgentCommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (exitCode: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      input.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode, stdout, stderr });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.command, [...input.args], {
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        ...(input.env !== undefined ? { env: input.env } : {}),
      });
    } catch {
      finish(null);
      return;
    }

    const onAbort = (): void => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore.
      }
      finish(null);
    };
    if (input.signal?.aborted) {
      onAbort();
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore.
      }
      finish(null);
    }, input.timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));

    if (child.stdin) {
      child.stdin.write(input.stdin);
      child.stdin.end();
    }
  });
}

function parseHostAgentStdout(kind: HostAgentCliKind, rawStdout: string): string | null {
  const trimmed = rawStdout.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (kind === "claude-code") {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const candidate =
        typeof parsed["result"] === "string"
          ? parsed["result"]
          : typeof parsed["text"] === "string"
            ? parsed["text"]
            : typeof parsed["content"] === "string"
              ? parsed["content"]
              : null;
      if (candidate !== null && candidate.trim().length > 0) {
        return candidate.trim();
      }
    } catch {
      // Fall back to plain stdout.
    }
  } else if (kind === "codex") {
    const lines = trimmed.split(/\r?\n/u).filter((line) => line.trim().length > 0);
    let lastAgentText: string | null = null;
    for (const line of lines) {
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        const msg =
          typeof event["message"] === "string"
            ? event["message"]
            : typeof event["text"] === "string"
              ? event["text"]
              : typeof event["result"] === "string"
                ? event["result"]
                : null;
        if (msg !== null && msg.trim().length > 0) {
          lastAgentText = msg.trim();
        }
        const item = event["item"];
        if (typeof item === "object" && item !== null && !Array.isArray(item)) {
          const itemText = (item as Record<string, unknown>)["text"];
          if (typeof itemText === "string" && itemText.trim().length > 0) {
            lastAgentText = itemText.trim();
          }
        }
      } catch {
        // Ignore non-JSON lines.
      }
    }
    if (lastAgentText !== null) {
      return lastAgentText;
    }
  }
  return trimmed;
}

export interface CreateHostAgentCliAdapterOptions {
  readonly spec: HostAgentCliSpec;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly runCommand?: HostAgentCommandRunner;
}

/**
 * Plane A headless host-agent CLI adapter (`claude -p`, `codex exec`, `cursor-agent -p`, `agy -p`).
 * Tagged via {@link isHostAgentLlmAdapter} so Plane B (`Ask` / `Simplify`) never spawns CLI processes.
 */
export function createHostAgentCliAdapter(
  options: CreateHostAgentCliAdapterOptions,
): WikiWizLlmAdapter {
  const { spec } = options;
  const runCommand = options.runCommand ?? defaultHostAgentCommandRunner;
  const timeoutMs = options.timeoutMs ?? 90_000;
  const modelId = `host-agent:${spec.kind}`;

  const adapter: WikiWizLlmAdapter = {
    isAvailable: () => true,
    resolveRoute: async () => ({ provider: "host-agent", model: modelId }),
    async complete(prompt, completeOptions = {}) {
      const combinedPrompt = [
        prompt.system.trim(),
        "",
        prompt.user.trim(),
      ]
        .filter((part) => part.length > 0)
        .join("\n");
      const childEnv: NodeJS.ProcessEnv = {
        ...(options.env ?? process.env),
        [WIKIWIZ_SWEEP_SUBPROCESS_ENV_VAR]: "1",
      };
      const resolvedCommand =
        options.runCommand !== undefined
          ? spec.binary
          : (resolveBinaryPath(spec.binary, childEnv, process.platform, {
              includeStandardGuiBins: true,
            }) ?? spec.binary);
      const res = await runCommand({
        command: resolvedCommand,
        args: spec.args,
        stdin: combinedPrompt,
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        env: childEnv,
        timeoutMs,
        ...(completeOptions.signal !== undefined ? { signal: completeOptions.signal } : {}),
      });
      if (res.exitCode !== 0) {
        return null;
      }
      return parseHostAgentStdout(spec.kind, res.stdout);
    },
    listModels: async () => [
      {
        provider: "host-agent",
        providerName: spec.label,
        model: modelId,
        modelName: spec.label,
        description: "Uses your host agent login for async Plane A authoring (no extra API key).",
      },
    ],
  };

  HOST_AGENT_ADAPTERS.add(adapter);
  return adapter;
}

/**
 * Host capability description consumed by {@link resolveBackgroundAiCapabilities} (`D023` §1-2).
 */
export interface BackgroundAiHostEnvironment {
  readonly hostId?: string;
  readonly hostLabel?: string;
  readonly hostBuiltinAvailable?: boolean;
  readonly hostAgentAvailable?: boolean;
  readonly hostAgentLabel?: string;
  readonly supportsCodingAgentHandoff?: boolean;
}

export interface ResolveBackgroundAiCapabilitiesInput {
  readonly settings: Pick<
    AiGlobalSettings,
    "source" | "provider" | "ollamaModel" | "apiKeyModel" | "modelId"
  >;
  readonly credential: AiCredentialStatus;
  readonly host?: BackgroundAiHostEnvironment;
}

/**
 * Resolves Plane A (async authoring & corpus audits) and Plane B (sub-second inline Ask & Simplify)
 * honestly across all 9 harnesses (`D023` §1-2).
 */
export function resolveBackgroundAiCapabilities(
  input: ResolveBackgroundAiCapabilitiesInput,
): AiPlaneCapabilities {
  const { settings, credential } = input;
  const host = input.host ?? {};
  const hostLabel = host.hostLabel ?? "This app";
  const hostBuiltinAvailable = host.hostBuiltinAvailable === true;
  const hostAgentAvailable = host.hostAgentAvailable === true;
  const supportsCodingAgentHandoff = host.supportsCodingAgentHandoff ?? false;

  if (settings.source === "off") {
    return {
      planeA: "rules-only",
      planeB: "rules-only",
      hostLabel,
      hostBuiltinAvailable,
      hostAgentAvailable,
      ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
      supportsInlineAsk: false,
      supportsInlineSimplify: false,
      reason: "Background AI is turned off (rules-only mode).",
    };
  }

  if (settings.source === "ollama") {
    const hasModel =
      (settings.ollamaModel ?? settings.modelId ?? "").trim().length > 0;
    if (hasModel) {
      return {
        planeA: "direct",
        planeB: "direct",
        hostLabel,
        hostBuiltinAvailable,
        hostAgentAvailable,
        ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
        supportsInlineAsk: true,
        supportsInlineSimplify: true,
        reason: null,
      };
    }
    const fallbackPlane = supportsCodingAgentHandoff ? "coding-agent-handoff" : "rules-only";
    return {
      planeA: fallbackPlane,
      planeB: fallbackPlane,
      hostLabel,
      hostBuiltinAvailable,
      hostAgentAvailable,
      ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
      supportsInlineAsk: false,
      supportsInlineSimplify: false,
      reason: "Select or detect a local model to enable direct synthesis.",
    };
  }

  if (settings.source === "api-key") {
    const hasModel =
      (settings.apiKeyModel ?? settings.modelId ?? "").trim().length > 0;
    if (credential.hasApiKey && hasModel) {
      return {
        planeA: "direct",
        planeB: "direct",
        hostLabel,
        hostBuiltinAvailable,
        hostAgentAvailable,
        ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
        supportsInlineAsk: true,
        supportsInlineSimplify: true,
        reason: null,
      };
    }
    const fallbackPlane = supportsCodingAgentHandoff ? "coding-agent-handoff" : "rules-only";
    return {
      planeA: fallbackPlane,
      planeB: fallbackPlane,
      hostLabel,
      hostBuiltinAvailable,
      hostAgentAvailable,
      ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
      supportsInlineAsk: false,
      supportsInlineSimplify: false,
      reason: !credential.hasApiKey
        ? "Save an API key in your OS credential vault (or env var) to enable direct synthesis."
        : "Choose a model id to enable direct synthesis.",
    };
  }

  // `source === "host-builtin"`
  if (hostBuiltinAvailable) {
    return {
      planeA: "direct",
      planeB: "direct",
      hostLabel,
      hostBuiltinAvailable: true,
      hostAgentAvailable,
      ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
      supportsInlineAsk: true,
      supportsInlineSimplify: true,
      reason: null,
    };
  }

  if (hostAgentAvailable) {
    return {
      planeA: "host-agent",
      planeB: supportsCodingAgentHandoff ? "coding-agent-handoff" : "rules-only",
      hostLabel,
      hostBuiltinAvailable: false,
      hostAgentAvailable: true,
      ...(host.hostAgentLabel !== undefined ? { hostAgentLabel: host.hostAgentLabel } : {}),
      supportsInlineAsk: false,
      supportsInlineSimplify: false,
      reason:
        "Async authoring uses your host background agent; inline Ask and Simplify use fast passages or Ask in chat.",
    };
  }

  if (supportsCodingAgentHandoff) {
    return {
      planeA: "coding-agent-handoff",
      planeB: "coding-agent-handoff",
      hostLabel,
      hostBuiltinAvailable: false,
      hostAgentAvailable: false,
      supportsInlineAsk: false,
      supportsInlineSimplify: false,
      reason:
        "This editor does not expose a direct background model API; use 1-click handoff (/wikiwiz-onboard, /wikiwiz-sweep, Ask in chat) or configure a local model / API key.",
    };
  }

  return {
    planeA: "rules-only",
    planeB: "rules-only",
    hostLabel,
    hostBuiltinAvailable: false,
    hostAgentAvailable: false,
    supportsInlineAsk: false,
    supportsInlineSimplify: false,
    reason: "No direct host model is active; deterministic offline rules are running.",
  };
}

export interface CreateTwoPlaneLlmAdaptersInput {
  readonly globalSettings: AiGlobalSettings;
  readonly credentialVault: CredentialVault;
  /** Optional direct host LLM adapter (e.g. DSH `ctx.llm` or `vscode.lm`). */
  readonly hostLlm?: WikiWizLlmAdapter;
  /** Optional host background agent adapter (Plane A only). */
  readonly hostAgentAdapter?: WikiWizLlmAdapter;
  readonly host?: BackgroundAiHostEnvironment;
  readonly fetchImpl?: typeof fetch;
}

export interface TwoPlaneLlmAdapters {
  readonly source: BackgroundAiSource;
  readonly capabilities: AiPlaneCapabilities;
  /** Plane A adapter for async onboarding, Sweeper, Home bootstrap, and conflict synthesis. */
  readonly planeA: WikiWizLlmAdapter;
  /** Plane B adapter for sub-second inline Ask & Simplify (never spawns slow CLI subprocesses). */
  readonly planeB: WikiWizLlmAdapter;
}

/**
 * Builds the concrete Plane A and Plane B {@link WikiWizLlmAdapter} pair from global settings and
 * the OS credential vault (`D023` §1-2). Makes zero network calls until `complete()` is called.
 */
export function createTwoPlaneLlmAdapters(
  input: CreateTwoPlaneLlmAdaptersInput,
): TwoPlaneLlmAdapters {
  const { globalSettings, credentialVault } = input;
  const hostDirect =
    input.hostLlm !== undefined &&
    !isHostAgentLlmAdapter(input.hostLlm) &&
    input.hostLlm.isAvailable()
      ? input.hostLlm
      : undefined;
  const hostAgent =
    input.hostAgentAdapter !== undefined && input.hostAgentAdapter.isAvailable()
      ? input.hostAgentAdapter
      : isHostAgentLlmAdapter(input.hostLlm) && input.hostLlm?.isAvailable()
        ? input.hostLlm
        : undefined;

  const capabilities = resolveBackgroundAiCapabilities({
    settings: globalSettings,
    credential: globalSettings.credential,
    host: {
      ...input.host,
      hostBuiltinAvailable: hostDirect !== undefined || input.host?.hostBuiltinAvailable === true,
      hostAgentAvailable: hostAgent !== undefined || input.host?.hostAgentAvailable === true,
    },
  });

  if (globalSettings.source === "off") {
    const noop = createNoopLlmAdapter();
    return { source: "off", capabilities, planeA: noop, planeB: noop };
  }

  if (globalSettings.source === "ollama") {
    const model = (globalSettings.ollamaModel ?? globalSettings.modelId ?? "").trim();
    if (model.length === 0) {
      const noop = createNoopLlmAdapter();
      return { source: "ollama", capabilities, planeA: noop, planeB: noop };
    }
    const direct = createByokLlmAdapter({
      config: normalizeByokLlmConfig({
        enabled: true,
        provider: "ollama",
        baseUrl: globalSettings.ollamaBaseUrl ?? BYOK_DEFAULT_BASE_URLS.ollama,
        model,
      }),
      ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
    });
    return { source: "ollama", capabilities, planeA: direct, planeB: direct };
  }

  if (globalSettings.source === "api-key") {
    const apiKeyProvider =
      globalSettings.credential.provider ??
      (globalSettings.provider !== null &&
      globalSettings.provider !== undefined &&
      globalSettings.provider !== "ollama"
        ? globalSettings.provider
        : "gemini");
    const byokProvider = mapApiKeyProviderToByokProvider(apiKeyProvider);
    const model = (globalSettings.apiKeyModel ?? globalSettings.modelId ?? "").trim();
    if (!globalSettings.credential.hasApiKey || model.length === 0) {
      const noop = createNoopLlmAdapter();
      return { source: "api-key", capabilities, planeA: noop, planeB: noop };
    }
    const direct = createByokLlmAdapter({
      config: normalizeByokLlmConfig({
        enabled: true,
        provider: byokProvider,
        ...(globalSettings.apiKeyBaseUrl ? { baseUrl: globalSettings.apiKeyBaseUrl } : {}),
        model,
      }),
      hasCredential: () => globalSettings.credential.hasApiKey,
      resolveApiKey: () =>
        credentialVault.resolveApiKey(globalSettings.credential.provider ?? undefined),
      ...(input.fetchImpl !== undefined ? { fetchImpl: input.fetchImpl } : {}),
    });
    return { source: "api-key", capabilities, planeA: direct, planeB: direct };
  }

  // `source === "host-builtin"`
  if (hostDirect !== undefined) {
    return {
      source: "host-builtin",
      capabilities,
      planeA: hostDirect,
      planeB: hostDirect,
    };
  }
  return {
    source: "host-builtin",
    capabilities,
    planeA: hostAgent ?? createNoopLlmAdapter(),
    // Plane B never runs slow host-agent CLI subprocesses.
    planeB: createNoopLlmAdapter(),
  };
}
