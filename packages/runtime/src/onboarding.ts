/**
 * Bounded, secret-safe brownfield project scanner (`D011`, `WOS-74`, `src/host/onboarding.ts`).
 *
 * Guided Existing-Project Onboarding starts from a directory that is *not* yet a WikiWiz vault, so
 * this module never opens a vault, a runtime, or a SQLite sidecar: it reads plain files plus an
 * optional `git log`. One `onboarding.preview` call therefore costs `0` `ctx.llm` calls and creates
 * `0` `.wikiwiz/*.sqlite` files, which keeps the pre-onboarding surface calm (`D011`).
 *
 * Every bound here is deliberate — discovery is fast and finite on a real monorepo:
 * - orientation docs at the repository root (`README*`, `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`,
 *   `ARCHITECTURE.md`),
 * - project/package manifests (`package.json`, `pnpm-workspace.yaml`, `pyproject.toml`,
 *   `Cargo.toml`, `go.mod`),
 * - the `docs/` and `adr/` Markdown trees down to a bounded depth and file count,
 * - up to `20` recent `git log` subjects when `.git` exists (gracefully empty on plain folders).
 *
 * Secrets and build noise never enter a preview or an LLM prompt: every candidate path is screened
 * by `isOnboardingSecretOrExcludedPath` (the locked `WOS-72` contract predicate), which rejects
 * `.env*`, `*.pem`, `*.key`, `*secret*`, `*credential*`, lockfiles, binary/media/document
 * extensions, and every `ONBOARDING_EXCLUDED_DIR_NAMES` segment (`node_modules`, `.git`,
 * `.wikiwiz`, `dist`, `build`, `.next`, `.worktrees`, `coverage`, `vendor`).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  clipSessionDistillationText,
  isOnboardingSecretOrExcludedPath,
  ONBOARDING_MAX_RECENT_COMMITS,
  ONBOARDING_MAX_SOURCE_EXCERPT_CHARS,
} from "./prompts.js";
import type { OnboardingRunMode, OnboardingSourceKind } from "./contracts.js";
import { notFound, validationError } from "./errors.js";
import { WORKSPACE_MANIFEST_RELATIVE_PATH } from "./vault.js";

/** Locked manifest path relative to a workspace root (`.wikiwiz/config.yaml`). */
export const ONBOARDING_MANIFEST_RELATIVE_PATH = WORKSPACE_MANIFEST_RELATIVE_PATH;

/** Nodes directory created by guided onboarding before any starter draft is ratified. */
export const ONBOARDING_NODES_DIR = "wiki" as const;

/** Maximum root orientation documents inspected per scan. */
export const ONBOARDING_MAX_ORIENTATION_FILES = 8;

/** Maximum `docs/**` + `adr/**` Markdown files inspected per scan. */
export const ONBOARDING_MAX_DOC_FILES = 12;

/** Maximum manifests inspected per scan. */
export const ONBOARDING_MAX_MANIFEST_FILES = 8;

/** Hard ceiling on discovered sources across every category. */
export const ONBOARDING_MAX_SCANNED_FILES = 32;

/** Directory depth ceiling inside `docs/` and `adr/` (0 = the directory itself). */
export const ONBOARDING_MAX_DOC_DIR_DEPTH = 3;

/** Per-file byte cap; larger files are skipped rather than partially parsed. */
export const ONBOARDING_MAX_SOURCE_FILE_BYTES = 64 * 1024;

/** Total bytes read across every discovered source before the scan stops adding files. */
export const ONBOARDING_MAX_TOTAL_SCANNED_BYTES = 512 * 1024;

/** Concise plain-English preview/digest cap per source. */
export const ONBOARDING_SOURCE_SUMMARY_MAX_CHARS = 200;

/** `git log` wall-clock ceiling so a pathological repository never stalls a preview. */
export const ONBOARDING_GIT_LOG_TIMEOUT_MS = 2_000;

/** Root-level orientation documents, with the `OnboardingSourceKind` each one reports. */
const ONBOARDING_ORIENTATION_MATCHERS: readonly {
  readonly pattern: RegExp;
  readonly kind: OnboardingSourceKind;
}[] = [
  { pattern: /^readme(?:\.[a-z0-9]+)?$/iu, kind: "readme" },
  { pattern: /^(?:agents|claude)\.md$/iu, kind: "agent-guide" },
  { pattern: /^contributing(?:\.[a-z0-9]+)?$/iu, kind: "doc" },
  { pattern: /^architecture(?:\.[a-z0-9]+)?$/iu, kind: "doc" },
];

/** Root-level project/package manifests inspected for structural orientation. */
const ONBOARDING_MANIFEST_FILE_NAMES: readonly string[] = [
  "package.json",
  "pnpm-workspace.yaml",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
];

/** Directories walked (bounded) for architecture notes, RFCs, and ADRs. */
const ONBOARDING_DOC_DIR_NAMES: readonly string[] = ["docs", "adr", "rfcs", "architecture"];

/** Maximum `packages/<pkg>/README.md` orientation documents inspected per monorepo scan. */
export const ONBOARDING_MAX_PACKAGE_README_FILES = 8;

const MANIFEST_FILE_NAME_SET: ReadonlySet<string> = new Set(ONBOARDING_MANIFEST_FILE_NAMES);

/** One discovered source: wire metadata plus the secret-free excerpt used for synthesis. */
export interface OnboardingScannedSource {
  /** Workspace-relative POSIX path (`"README.md"`, `"docs/architecture.md"`, `"package.json"`). */
  readonly relativePath: string;
  readonly kind: OnboardingSourceKind;
  /** Exact UTF-8 byte size of the discovered file. */
  readonly byteLength: number;
  /** Concise plain-English preview or manifest summary (secret-free, `<= 200` chars). */
  readonly summary: string;
  /** Bounded, secret-free excerpt handed to the starter-pack prompt (never the raw file). */
  readonly excerpt: string;
}

/** Result of one bounded repository scan. */
export interface OnboardingScanResult {
  /** Absolute directory that was scanned. */
  readonly workspacePath: string;
  /** Human-readable project label derived from the folder basename (`D022`) or an override. */
  readonly projectName: string;
  /** Discovered sources in prompt priority order (orientation, manifests, packages, docs/ADR/RFC). */
  readonly sources: readonly OnboardingScannedSource[];
  /** Up to `20` recent commit subjects; always `[]` when the folder is not a Git repository. */
  readonly recentCommitSubjects: readonly string[];
  /** `true` when a `.git` entry exists at the scan root (directory or linked-worktree file). */
  readonly gitAvailable: boolean;
  /** Sum of every source's `byteLength` (bounded by `ONBOARDING_MAX_TOTAL_SCANNED_BYTES`). */
  readonly totalScannedBytes: number;
  /** `true` when pre-existing docs, manifests, source files, or Git commit history exist (`D016`). */
  readonly hasExistingProjectSignals: boolean;
  /** `"empty-vault"` for brand-new empty folders; `"starter-pack"` for existing projects (`D016`). */
  readonly recommendedMode: OnboardingRunMode;
  /** Subdirectories inspected during brownfield discovery (`D022`). */
  readonly scannedDirectories: readonly string[];
  /** Top 5 active Git-churn directories (offline `git log --name-only -n 100`, fail-open `[]`, `WOS-208`). */
  readonly topChurnDirectories: readonly string[];
}

export interface ScanProjectForOnboardingOptions {
  readonly workspacePath: string;
  /** Explicit human project display name override (wins over discovery). */
  readonly projectName?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

function assertNotAbortedOnboarding(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    const reason: unknown = signal.reason;
    if (reason instanceof Error && reason.name === "AbortError") {
      throw reason;
    }
    const error = new Error("WikiWiz onboarding scan was aborted.");
    error.name = "AbortError";
    throw error;
  }
}

/** Resolves and validates the directory a scan is allowed to read. */
export function resolveOnboardingScanRoot(workspacePath: string): string {
  const raw = typeof workspacePath === "string" ? workspacePath.trim() : "";
  if (raw.length === 0) {
    throw validationError("onboarding requires a non-empty `workspacePath` directory.");
  }
  const absolute = path.resolve(raw);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(absolute);
  } catch {
    throw notFound(
      `onboarding cannot read workspacePath "${absolute}": the directory does not exist.`,
      { workspacePath: absolute },
    );
  }
  if (!stats.isDirectory()) {
    throw validationError(`onboarding workspacePath "${absolute}" is not a directory.`, {
      workspacePath: absolute,
    });
  }
  return absolute;
}

/** `true` when the directory itself carries `.wikiwiz/config.yaml` (never an ancestor — `D008`). */
export function hasOnboardingWorkspaceManifest(workspacePath: string): boolean {
  const raw = typeof workspacePath === "string" ? workspacePath.trim() : "";
  if (raw.length === 0) {
    return false;
  }
  try {
    return fs.existsSync(path.join(path.resolve(raw), ONBOARDING_MANIFEST_RELATIVE_PATH));
  } catch {
    return false;
  }
}

/**
 * `true` when `workspacePath` is an existing directory on disk that has no `.wikiwiz/config.yaml`
 * of its own (`D011`). Missing paths return `false` so callers still report `NOT_FOUND` honestly.
 */
export function isExistingUninitializedWorkspaceDir(workspacePath: string): boolean {
  const raw = typeof workspacePath === "string" ? workspacePath.trim() : "";
  if (raw.length === 0) {
    return false;
  }
  const absolute = path.resolve(raw);
  try {
    if (!fs.statSync(absolute).isDirectory()) {
      return false;
    }
  } catch {
    return false;
  }
  return !hasOnboardingWorkspaceManifest(absolute);
}

/** `true` when a `.git` directory (or linked-worktree `.git` file) sits at the scan root. */
export function isOnboardingGitRepository(workspacePath: string): boolean {
  try {
    return fs.existsSync(path.join(path.resolve(workspacePath), ".git"));
  } catch {
    return false;
  }
}

/** Strips inline Markdown so a preview summary reads as plain English (`D010`). */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[\[([a-zA-Z0-9_./:-]+)\|([^\]]+)\]\]/gu, "$2")
    .replace(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/gu, "$1")
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s*\u2014\s*/gu, ", ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Cuts a plain-English sentence at a word boundary without mid-word clipping. */
function clipPlainSentence(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxChars) {
    return clean;
  }
  const window = clean.slice(0, maxChars);
  const lastSpace = window.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.6) ? window.slice(0, lastSpace) : window;
  return `${cut.replace(/[\s,;:.-]+$/u, "")}…`;
}

/** Reads one JSON manifest defensively (a malformed `package.json` is not a scan failure). */
function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** First `key = "value"` / `key: value` occurrence in a TOML/YAML-ish manifest. */
function readManifestScalar(text: string, keys: readonly string[]): string | null {
  for (const key of keys) {
    const pattern = new RegExp(`^\\s*${key}\\s*[=:]\\s*(.+)$`, "imu");
    const match = pattern.exec(text);
    const raw = match?.[1]?.trim().replace(/^["']|["']$/gu, "");
    if (raw !== undefined && raw.length > 0) {
      return raw;
    }
  }
  return null;
}

/** Summarizes a project/package manifest without echoing any secret-bearing content. */
export function summarizeOnboardingManifest(relativePath: string, text: string): string {
  const fileName = relativePath.split("/").filter((part) => part.length > 0).pop() ?? relativePath;

  if (fileName === "package.json") {
    const record = parseJsonRecord(text);
    if (record !== null) {
      const rawName = typeof record["name"] === "string" ? record["name"].trim() : "";
      const description =
        typeof record["description"] === "string" ? stripInlineMarkdown(record["description"]) : "";
      const scripts =
        typeof record["scripts"] === "object" && record["scripts"] !== null
          ? Object.keys(record["scripts"] as Record<string, unknown>)
          : [];
      const parts: string[] = [];
      if (rawName.length > 0) {
        parts.push(`Package ${rawName}.`);
      }
      if (description.length > 0) {
        parts.push(description);
      }
      if (scripts.length > 0) {
        parts.push(
          `${scripts.length} npm script${scripts.length === 1 ? "" : "s"}: ${scripts
            .slice(0, 6)
            .join(", ")}.`,
        );
      }
      if (parts.length > 0) {
        return clipPlainSentence(parts.join(" "), ONBOARDING_SOURCE_SUMMARY_MAX_CHARS);
      }
    }
  }

  if (fileName === "pnpm-workspace.yaml" || fileName === "pnpm-workspace.yml") {
    const globs: string[] = [];
    for (const line of text.split(/\r?\n/u)) {
      const match = /^\s*-\s*["']?([^"'#\s]+)["']?\s*$/u.exec(line);
      if (match?.[1] !== undefined) {
        globs.push(match[1]);
      }
    }
    if (globs.length > 0) {
      return clipPlainSentence(
        `Workspace package globs: ${globs.slice(0, 8).join(", ")}.`,
        ONBOARDING_SOURCE_SUMMARY_MAX_CHARS,
      );
    }
  }

  if (fileName === "go.mod") {
    const modulePath = readManifestScalar(text, ["module"]);
    if (modulePath !== null) {
      return clipPlainSentence(
        `Go module ${modulePath}.`,
        ONBOARDING_SOURCE_SUMMARY_MAX_CHARS,
      );
    }
  }

  if (fileName === "pyproject.toml" || fileName === "Cargo.toml") {
    const name = readManifestScalar(text, ["name"]);
    const description = readManifestScalar(text, ["description"]);
    const label = fileName === "Cargo.toml" ? "Rust crate" : "Python project";
    const parts: string[] = [];
    if (name !== null) {
      parts.push(`${label} ${name}.`);
    }
    if (description !== null) {
      parts.push(stripInlineMarkdown(description));
    }
    if (parts.length > 0) {
      return clipPlainSentence(parts.join(" "), ONBOARDING_SOURCE_SUMMARY_MAX_CHARS);
    }
  }

  return summarizeOnboardingProse(relativePath, text);
}

/** First meaningful prose line of a documentation file, stripped of Markdown noise. */
export function summarizeOnboardingProse(relativePath: string, text: string): string {
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    if (/^(?:#{1,6}\s|```|~~~|\||>|---|===|<!--|!\[)/u.test(line)) {
      continue;
    }
    if (/^[-*+]\s/u.test(line)) {
      const bullet = stripInlineMarkdown(line.replace(/^[-*+]\s+/u, ""));
      if (bullet.length >= 12) {
        return clipPlainSentence(bullet, ONBOARDING_SOURCE_SUMMARY_MAX_CHARS);
      }
      continue;
    }
    const plain = stripInlineMarkdown(line);
    if (plain.length >= 12) {
      return clipPlainSentence(plain, ONBOARDING_SOURCE_SUMMARY_MAX_CHARS);
    }
  }
  const fileName = relativePath.split("/").filter((part) => part.length > 0).pop() ?? relativePath;
  return `Repository document ${fileName}.`;
}

/** Summarizes one discovered source according to its kind. */
export function summarizeOnboardingSource(
  relativePath: string,
  text: string,
  kind: OnboardingSourceKind,
): string {
  if (kind === "manifest") {
    return summarizeOnboardingManifest(relativePath, text);
  }
  return summarizeOnboardingProse(relativePath, text);
}

/** Humanizes a project label (`"@acme/ledger-core"` -> `"Ledger Core"`). */
export function humanizeProjectLabel(raw: string): string {
  const cleaned = (typeof raw === "string" ? raw : "")
    .replace(/^@[^/]+\//u, "")
    .replace(/\.(?:json|toml|ya?ml|mod)$/iu, "")
    .replace(/[^A-Za-z0-9]+/gu, " ")
    .trim();
  if (cleaned.length === 0) {
    return "Project";
  }
  return cleaned
    .split(/\s+/u)
    .slice(0, 8)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ")
    .slice(0, 80);
}

/**
 * Derives the project display name strictly from the directory basename (`D022` §4:
 * `onboarding_default_name_from_folder_basename: true`, `onboarding_ignores_package_json_name: true`).
 * Keeps optional `_packageJsonText` parameter for backwards-compatible callers.
 */
export function deriveOnboardingProjectName(
  workspacePath: string,
  _packageJsonText?: string | null,
): string {
  const base = path.basename(path.resolve(workspacePath));
  return humanizeProjectLabel(base.length > 0 ? base : "Project");
}

/** Reads up to `limit` recent `git log` subjects, degrading to `[]` on any failure. */
export function readRecentCommitSubjects(
  workspacePath: string,
  limit: number = ONBOARDING_MAX_RECENT_COMMITS,
): readonly string[] {
  if (!isOnboardingGitRepository(workspacePath)) {
    return [];
  }
  const requested =
    Number.isFinite(limit) && limit > 0
      ? Math.min(Math.trunc(limit), ONBOARDING_MAX_RECENT_COMMITS)
      : ONBOARDING_MAX_RECENT_COMMITS;
  try {
    const stdout = execFileSync(
      "git",
      ["-C", workspacePath, "log", "-n", String(requested), "--no-color", "--pretty=format:%s"],
      {
        encoding: "utf8",
        timeout: ONBOARDING_GIT_LOG_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    const seen = new Set<string>();
    const subjects: string[] = [];
    for (const line of stdout.split(/\r?\n/u)) {
      const subject = line.trim();
      if (subject.length === 0 || seen.has(subject)) {
        continue;
      }
      seen.add(subject);
      subjects.push(subject);
      if (subjects.length >= requested) {
        break;
      }
    }
    return subjects;
  } catch {
    return [];
  }
}

interface DiscoveredSource {
  readonly relativePath: string;
  readonly kind: OnboardingSourceKind;
}

/** Lists root orientation documents in a stable, deterministic order. */
function discoverOrientationSources(scanRoot: string): readonly DiscoveredSource[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(scanRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: DiscoveredSource[] = [];
  const seen = new Set<string>();
  for (const matcher of ONBOARDING_ORIENTATION_MATCHERS) {
    const matches = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => matcher.pattern.test(name))
      .filter((name) => !isOnboardingSecretOrExcludedPath(name))
      .sort((left, right) => left.localeCompare(right));
    for (const name of matches) {
      if (seen.has(name) || found.length >= ONBOARDING_MAX_ORIENTATION_FILES) {
        continue;
      }
      seen.add(name);
      found.push({ relativePath: name, kind: matcher.kind });
    }
  }
  return found;
}

/** Lists root-level project/package manifests in locked order. */
function discoverManifestSources(scanRoot: string): readonly DiscoveredSource[] {
  const found: DiscoveredSource[] = [];
  for (const name of ONBOARDING_MANIFEST_FILE_NAMES) {
    if (found.length >= ONBOARDING_MAX_MANIFEST_FILES) {
      break;
    }
    if (isOnboardingSecretOrExcludedPath(name)) {
      continue;
    }
    try {
      if (!fs.statSync(path.join(scanRoot, name)).isFile()) {
        continue;
      }
    } catch {
      continue;
    }
    found.push({ relativePath: name, kind: "manifest" });
  }
  return found;
}

/** Walks one documentation tree breadth-first, honouring depth/count/secret bounds. */
function discoverDocumentationSources(
  scanRoot: string,
  docDirName: string,
  limit: number,
): readonly DiscoveredSource[] {
  if (limit <= 0) {
    return [];
  }
  const found: DiscoveredSource[] = [];
  const queue: { readonly relativeDir: string; readonly depth: number }[] = [
    { relativeDir: docDirName, depth: 0 },
  ];
  while (queue.length > 0 && found.length < limit) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    const absoluteDir = path.join(scanRoot, ...current.relativeDir.split("/"));
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of sorted) {
      if (found.length >= limit) {
        break;
      }
      const relativePath = `${current.relativeDir}/${entry.name}`;
      if (isOnboardingSecretOrExcludedPath(relativePath)) {
        continue;
      }
      if (entry.isDirectory()) {
        if (current.depth < ONBOARDING_MAX_DOC_DIR_DEPTH) {
          queue.push({ relativeDir: relativePath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile() || !/\.md$/iu.test(entry.name)) {
        continue;
      }
      found.push({ relativePath, kind: docDirName === "adr" ? "adr" : "doc" });
    }
  }
  return found;
}

interface ReadSourceResult {
  readonly text: string;
  readonly byteLength: number;
}

/** Reads one source under the per-file byte cap, rejecting binary content. */
function readSourceText(absolutePath: string): ReadSourceResult | null {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(absolutePath);
  } catch {
    return null;
  }
  if (!stats.isFile() || stats.size === 0 || stats.size > ONBOARDING_MAX_SOURCE_FILE_BYTES) {
    return null;
  }
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(absolutePath);
  } catch {
    return null;
  }
  if (buffer.byteLength === 0 || buffer.byteLength > ONBOARDING_MAX_SOURCE_FILE_BYTES) {
    return null;
  }
  // A NUL byte is the cheap, dependable binary heuristic: never feed compiled or media bytes
  // into a preview or an LLM prompt.
  if (buffer.includes(0)) {
    return null;
  }
  const text = buffer.toString("utf8");
  if (text.trim().length === 0) {
    return null;
  }
  return { text, byteLength: buffer.byteLength };
}

/** Discovers `packages/<pkg>/README.md` inside monorepos in deterministic package order (`D022`). */
function discoverPackageReadmeSources(scanRoot: string): readonly DiscoveredSource[] {
  const packagesDir = path.join(scanRoot, "packages");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(packagesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: DiscoveredSource[] = [];
  const sortedDirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  for (const dirName of sortedDirs) {
    if (found.length >= ONBOARDING_MAX_PACKAGE_README_FILES) {
      break;
    }
    const subDir = path.join(packagesDir, dirName);
    let subEntries: fs.Dirent[];
    try {
      subEntries = fs.readdirSync(subDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const readmeEntry = subEntries
      .filter((entry) => entry.isFile() && /^readme(?:\.md)?$/iu.test(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name))[0];
    if (readmeEntry === undefined) {
      continue;
    }
    const relativePath = `packages/${dirName}/${readmeEntry.name}`;
    if (isOnboardingSecretOrExcludedPath(relativePath)) {
      continue;
    }
    found.push({ relativePath, kind: "readme" });
  }
  return found;
}

/** Maximum `.cursor/rules/**` files discovered per onboarding scan (`WOS-208`). */
export const ONBOARDING_MAX_CURSOR_RULE_FILES = 8;

/** Maximum active Git-churn directories surfaced in scanner output (`WOS-208`). */
export const ONBOARDING_MAX_CHURN_DIRECTORIES = 5;

/**
 * Reads top `limit` active Git-churn directories from recent history (`git log --name-only -n 100`).
 * Strictly offline and fail-open (`[]` on non-Git folders or errors).
 */
export function readTopGitChurnDirectories(
  workspacePath: string,
  limit: number = ONBOARDING_MAX_CHURN_DIRECTORIES,
): readonly string[] {
  if (!isOnboardingGitRepository(workspacePath)) {
    return [];
  }
  const requested =
    Number.isFinite(limit) && limit > 0
      ? Math.min(Math.trunc(limit), ONBOARDING_MAX_CHURN_DIRECTORIES)
      : ONBOARDING_MAX_CHURN_DIRECTORIES;
  try {
    const stdout = execFileSync(
      "git",
      ["-C", workspacePath, "log", "--name-only", "-n", "100", "--no-color", "--format="],
      {
        encoding: "utf8",
        timeout: ONBOARDING_GIT_LOG_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    const counts = new Map<string, number>();
    for (const rawLine of stdout.split(/\r?\n/u)) {
      const normalized = rawLine.trim().replaceAll("\\", "/").replace(/^\.\//u, "");
      if (normalized.length === 0 || isOnboardingSecretOrExcludedPath(normalized)) {
        continue;
      }
      const segments = normalized.split("/").filter((part) => part.length > 0);
      if (segments.length <= 1) {
        continue;
      }
      // Group by top 2 segments when nested (`packages/runtime`), otherwise top segment (`src`).
      const dirKey = segments.length >= 3 ? `${segments[0]}/${segments[1]}` : segments[0]!;
      counts.set(dirKey, (counts.get(dirKey) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, requested)
      .map(([dir]) => dir);
  } catch {
    return [];
  }
}

/** Discovers `.cursor/rules/**` (`.mdc`/`.md`) and `.github/copilot-instructions.md` (`WOS-208`). */
function discoverHarnessRuleSources(scanRoot: string): readonly DiscoveredSource[] {
  const found: DiscoveredSource[] = [];

  const copilotPath = ".github/copilot-instructions.md";
  if (!isOnboardingSecretOrExcludedPath(copilotPath)) {
    try {
      if (fs.statSync(path.join(scanRoot, ".github", "copilot-instructions.md")).isFile()) {
        found.push({ relativePath: copilotPath, kind: "agent-guide" });
      }
    } catch {
      // Absent.
    }
  }

  const queue: { readonly relativeDir: string; readonly depth: number }[] = [
    { relativeDir: ".cursor/rules", depth: 0 },
  ];
  let cursorRuleCount = 0;
  while (queue.length > 0 && cursorRuleCount < ONBOARDING_MAX_CURSOR_RULE_FILES) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    const absoluteDir = path.join(scanRoot, ...current.relativeDir.split("/"));
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of sorted) {
      if (cursorRuleCount >= ONBOARDING_MAX_CURSOR_RULE_FILES) {
        break;
      }
      const relativePath = `${current.relativeDir}/${entry.name}`;
      if (isOnboardingSecretOrExcludedPath(relativePath)) {
        continue;
      }
      if (entry.isDirectory()) {
        if (current.depth < 2) {
          queue.push({ relativeDir: relativePath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile() || !/\.(?:mdc|md)$/iu.test(entry.name)) {
        continue;
      }
      cursorRuleCount += 1;
      found.push({ relativePath, kind: "agent-guide" });
    }
  }

  return found;
}

/** Discovered candidates in prompt priority order: orientation, harness rules, manifests, package READMEs, docs/ADR/RFC/architecture(/wiki). */
function discoverOnboardingCandidates(
  scanRoot: string,
  includePreexistingWiki: boolean,
): {
  readonly candidates: readonly DiscoveredSource[];
  readonly scannedDirectories: readonly string[];
} {
  const candidates: DiscoveredSource[] = [];
  const seen = new Set<string>();
  const scannedDirectories: string[] = [];
  const push = (source: DiscoveredSource): void => {
    if (seen.has(source.relativePath) || candidates.length >= ONBOARDING_MAX_SCANNED_FILES) {
      return;
    }
    seen.add(source.relativePath);
    candidates.push(source);
  };

  for (const source of discoverOrientationSources(scanRoot)) {
    push(source);
  }
  for (const source of discoverHarnessRuleSources(scanRoot)) {
    push(source);
  }
  for (const source of discoverManifestSources(scanRoot)) {
    push(source);
  }
  const packageReadmes = discoverPackageReadmeSources(scanRoot);
  if (fs.existsSync(path.join(scanRoot, "packages"))) {
    try {
      if (fs.statSync(path.join(scanRoot, "packages")).isDirectory()) {
        scannedDirectories.push("packages");
      }
    } catch {
      // Ignore unreadable directory check.
    }
  }
  for (const source of packageReadmes) {
    push(source);
  }

  const docDirs = includePreexistingWiki
    ? [...ONBOARDING_DOC_DIR_NAMES, "wiki"]
    : ONBOARDING_DOC_DIR_NAMES;
  for (const docDirName of docDirs) {
    try {
      if (fs.statSync(path.join(scanRoot, docDirName)).isDirectory()) {
        scannedDirectories.push(docDirName);
      }
    } catch {
      // Directory absent; skip tracking.
    }
    const remaining = ONBOARDING_MAX_SCANNED_FILES - candidates.length;
    const kind: OnboardingSourceKind = docDirName === "adr" ? "adr" : "doc";
    const docSources = discoverDocumentationSources(
      scanRoot,
      docDirName,
      Math.min(remaining, ONBOARDING_MAX_DOC_FILES),
    ).map((source) => ({ relativePath: source.relativePath, kind }));
    for (const source of docSources) {
      push(source);
    }
  }
  return { candidates, scannedDirectories };
}

/** Directory basenames ignored when checking if a folder has pre-existing project files (`D016`). */
const EMPTY_PROJECT_IGNORED_DIR_NAMES: ReadonlySet<string> = new Set([
  ".git",
  ".wikiwiz",
  "node_modules",
  ".worktrees",
  "dist",
  "build",
  ".next",
  "coverage",
  "vendor",
  ".trash",
  ".trashes",
  ".spotlight-v100",
  ".fseventsd",
]);

/** OS metadata filenames ignored when checking if a folder has pre-existing project files (`D016`). */
const EMPTY_PROJECT_IGNORED_FILE_NAMES: ReadonlySet<string> = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
]);

/** Depth and entry ceilings for the bounded empty-folder probe. */
const EMPTY_PROJECT_SCAN_MAX_DEPTH = 3;
const EMPTY_PROJECT_SCAN_MAX_ENTRIES = 200;

/**
 * Fast, bounded probe returning `true` if `scanRoot` contains any pre-existing project file
 * (source file, document, config, etc.) outside OS metadata, `.git`, `.wikiwiz`, build caches,
 * and empty directories (`D016`).
 */
export function hasExistingProjectFiles(scanRoot: string, signal?: AbortSignal): boolean {
  const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: scanRoot, depth: 0 }];
  let inspected = 0;

  while (queue.length > 0 && inspected < EMPTY_PROJECT_SCAN_MAX_ENTRIES) {
    assertNotAbortedOnboarding(signal);
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (inspected >= EMPTY_PROJECT_SCAN_MAX_ENTRIES) {
        break;
      }
      inspected += 1;
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (
          !EMPTY_PROJECT_IGNORED_DIR_NAMES.has(lower) &&
          current.depth < EMPTY_PROJECT_SCAN_MAX_DEPTH
        ) {
          queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
        }
        continue;
      }
      if (EMPTY_PROJECT_IGNORED_FILE_NAMES.has(lower) || entry.name.startsWith("._")) {
        continue;
      }
      if (entry.isFile()) {
        return true;
      }
      if (entry.isSymbolicLink()) {
        try {
          if (fs.statSync(path.join(current.dir, entry.name)).isFile()) {
            return true;
          }
        } catch {
          // Ignore broken symlinks.
        }
      }
    }
  }
  return false;
}

/**
 * Scans one directory for bounded, secret-safe onboarding context (`D011`).
 *
 * The returned excerpts are the *only* project text that ever reaches
 * `buildProjectOnboardingPrompt`, so a `.env` file, a private key, a lockfile, or a binary artifact
 * can never leak into a preview or an LLM prompt.
 */
export function scanProjectForOnboarding(
  options: ScanProjectForOnboardingOptions,
): OnboardingScanResult {
  assertNotAbortedOnboarding(options.signal);
  const scanRoot = resolveOnboardingScanRoot(options.workspacePath);
  const alreadyInitialized = hasOnboardingWorkspaceManifest(scanRoot);

  const override = typeof options.projectName === "string" ? options.projectName.trim() : "";
  const projectName =
    override.length > 0
      ? override
      : deriveOnboardingProjectName(scanRoot);

  const discovery = discoverOnboardingCandidates(scanRoot, !alreadyInitialized);
  const sources: OnboardingScannedSource[] = [];
  let totalScannedBytes = 0;
  for (const candidate of discovery.candidates) {
    assertNotAbortedOnboarding(options.signal);
    if (totalScannedBytes >= ONBOARDING_MAX_TOTAL_SCANNED_BYTES) {
      break;
    }
    const read = readSourceText(path.join(scanRoot, ...candidate.relativePath.split("/")));
    if (read === null) {
      continue;
    }
    if (totalScannedBytes + read.byteLength > ONBOARDING_MAX_TOTAL_SCANNED_BYTES) {
      break;
    }
    totalScannedBytes += read.byteLength;
    sources.push({
      relativePath: candidate.relativePath,
      kind: candidate.kind,
      byteLength: read.byteLength,
      summary: summarizeOnboardingSource(candidate.relativePath, read.text, candidate.kind),
      excerpt: clipSessionDistillationText(read.text, ONBOARDING_MAX_SOURCE_EXCERPT_CHARS),
    });
  }

  const gitAvailable = isOnboardingGitRepository(scanRoot);
  const recentCommitSubjects = gitAvailable
    ? readRecentCommitSubjects(scanRoot, ONBOARDING_MAX_RECENT_COMMITS)
    : [];
  const topChurnDirectories = gitAvailable
    ? readTopGitChurnDirectories(scanRoot, ONBOARDING_MAX_CHURN_DIRECTORIES)
    : [];
  const hasExistingProjectSignals =
    sources.length > 0 ||
    recentCommitSubjects.length > 0 ||
    hasExistingProjectFiles(scanRoot, options.signal);
  const recommendedMode: OnboardingRunMode = hasExistingProjectSignals
    ? "starter-pack"
    : "empty-vault";

  return {
    workspacePath: scanRoot,
    projectName,
    sources,
    recentCommitSubjects,
    gitAvailable,
    totalScannedBytes,
    hasExistingProjectSignals,
    recommendedMode,
    scannedDirectories: discovery.scannedDirectories,
    topChurnDirectories,
  };
}

/** `true` when a discovered path would be rejected by the locked secret/excluded predicate. */
export function isOnboardingSourceExcluded(relativePath: string): boolean {
  return isOnboardingSecretOrExcludedPath(relativePath);
}

/** Locked manifest file name set, exported for onboarding tests and diagnostics. */
export function isOnboardingManifestFileName(fileName: string): boolean {
  return MANIFEST_FILE_NAME_SET.has(fileName);
}
