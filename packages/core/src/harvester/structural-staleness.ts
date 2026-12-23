/**
 * Deterministic structural doc-staleness detection for the Speed 1 Harvester (`D015`, `WOS-99`).
 *
 * A landed commit can invalidate an architecture/playbook/spec/landmine doc without editing it:
 *
 * 1. **Infrastructure anchors** — adding or removing `wrangler.jsonc` / `vercel.json` /
 *    `Dockerfile` / `_redirects` / root package manifests changes the deployment or build model a
 *    doc describes. A Vercel-to-Cloudflare migration is the canonical case.
 * 2. **Scoped churn** — a commit that rewrites a meaningful number of files covered by a doc's
 *    `path:` scopes, while never touching the doc, usually means the described system moved on.
 *
 * Everything here is pure and offline: no clocks, no Git calls, no model calls. The synthesizer
 * turns findings into capped `flag-needs-review` Context Diff proposals.
 */

import { execFileSync } from "node:child_process";

import type {
  HarvestedGitCommit,
  ProposalSubmission,
  ProvenanceRef,
  ScopeSelector,
  SymbolStalenessChangeKind,
  SymbolStalenessFinding,
  WikiNode,
} from "../contracts/index.js";

/**
 * Minimum number of changed files inside one doc's `path:` scopes before scoped churn counts as
 * structural. Three is deliberately conservative: a one-file edit is ordinary iteration, while a
 * multi-file commit that leaves the describing doc untouched is the stale-doc signal.
 */
export const STRUCTURAL_DOC_STALENESS_MIN_SCOPED_CHURN_PATHS = 3;

/** Node types whose prose describes live systems and therefore goes stale structurally. */
const STRUCTURAL_DOC_NODE_TYPES: ReadonlySet<string> = new Set([
  "architecture",
  "playbook",
  "spec",
  "landmine",
]);

/** Node id of the pinned front-door story doc (`wiki/home.md`, `type: playbook`). */
const HOME_NODE_ID = "home";

/** Deployment/anchor family: the basenames that signal a hosting or build-model change. */
export interface AnchorFamily {
  readonly id: "cloudflare" | "vercel" | "netlify" | "docker" | "static-hosting" | "package-manifests";
  /** Basenames (lowercased) whose appearance in `changedPaths` triggers the family. */
  readonly basenames: readonly string[];
  /** Case-insensitive keywords that mark a document as describing this family. */
  readonly keywords: readonly string[];
  /** Whether matching only applies to repository-root files (package manifests). */
  readonly rootOnly: boolean;
}

export const STRUCTURAL_ANCHOR_FAMILIES: readonly AnchorFamily[] = [
  {
    id: "cloudflare",
    basenames: ["wrangler.jsonc", "wrangler.json", "wrangler.toml"],
    keywords: ["wrangler", "cloudflare", "cloudflare workers", "workers.dev"],
    rootOnly: false,
  },
  {
    id: "vercel",
    basenames: ["vercel.json"],
    keywords: ["vercel"],
    rootOnly: false,
  },
  {
    id: "netlify",
    basenames: ["netlify.toml"],
    keywords: ["netlify"],
    rootOnly: false,
  },
  {
    id: "docker",
    basenames: ["dockerfile", "docker-compose.yml", "docker-compose.yaml", "compose.yml"],
    keywords: ["docker", "container image"],
    rootOnly: false,
  },
  {
    id: "static-hosting",
    basenames: ["_redirects", "_headers"],
    keywords: ["_redirects", "_headers", "static hosting", "redirect rules"],
    rootOnly: false,
  },
  {
    id: "package-manifests",
    basenames: [
      "package.json",
      "pnpm-workspace.yaml",
      "pnpm-workspace.yml",
      "turbo.json",
      "nx.json",
      "lerna.json",
    ],
    keywords: ["pnpm-workspace", "workspace topology", "monorepo package"],
    rootOnly: true,
  },
];

/** One doc the Harvester believes went structurally stale. */
export interface StructuralDocStalenessFinding {
  readonly kind: "infra-anchor" | "scoped-churn";
  readonly node: WikiNode;
  /** Commits that produced the signal, newest first. */
  readonly commits: readonly HarvestedGitCommit[];
  /** Changed repository-relative paths that produced the signal. */
  readonly changedPaths: readonly string[];
  /** `path:` scope selectors that matched (`[]` for textual anchor matches). */
  readonly matchedScopes: readonly ScopeSelector[];
  /** Anchor families that changed (`[]` for `scoped-churn`). */
  readonly anchorFamilies: readonly string[];
  /** One-line human summary used in the proposal rationale. */
  readonly summary: string;
}

/** Inputs for deterministic structural detection. */
export interface DetectStructuralDocStalenessInput {
  readonly nodes: readonly WikiNode[];
  readonly commits: readonly HarvestedGitCommit[];
  readonly minScopedChurnPaths?: number;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `pluralize(1, "path")` -> `"1 path"`, `pluralize(2, "path")` -> `"2 paths"`. */
function pluralizeAbsolute(count: number, singular: string): string {
  return `${String(count)} ${singular}${count === 1 ? "" : "s"}`;
}

/** Escapes a literal string for safe use inside a `RegExp`. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Converts one `path:` scope glob (`**`, `*`, `?`) into a workspace-path matcher. */
export function globToRegExp(glob: string): RegExp {
  const normalized = glob.trim().replace(/^\.\//u, "");
  let pattern = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    if (character === "*") {
      if (normalized[index + 1] === "*") {
        index += 1;
        if (normalized[index + 1] === "/") {
          index += 1;
          pattern += "(?:.*/)?";
        } else {
          pattern += ".*";
        }
      } else {
        pattern += "[^/]*";
      }
    } else if (character === "?") {
      pattern += "[^/]";
    } else {
      pattern += escapeRegExp(character ?? "");
    }
  }
  return new RegExp(`${pattern}$`, "u");
}

/** Returns `true` when `relativePath` is covered by one `path:` scope glob. */
export function pathMatchesScope(scope: ScopeSelector, relativePath: string): boolean {
  const trimmed = scope.trim();
  if (!trimmed.startsWith("path:")) {
    return false;
  }
  const pattern = trimmed.slice("path:".length).trim();
  if (pattern.length === 0) {
    return false;
  }
  return globToRegExp(pattern).test(relativePath);
}

/** Returns `true` when a node is a live doc whose prose can go structurally stale. */
export function isLiveStructuralDocNode(node: WikiNode): boolean {
  if (node.status === "superseded" || node.status === "archived") {
    return false;
  }
  return node.id === HOME_NODE_ID || STRUCTURAL_DOC_NODE_TYPES.has(node.type);
}

/** Resolves the anchor family for one repository-relative path, if any. */
export function classifyAnchorPath(relativePath: string): AnchorFamily | null {
  const normalized = relativePath.replace(/^\.\//u, "");
  const basename = (normalized.split("/").pop() ?? "").toLowerCase();
  const isRootPath = !normalized.includes("/");
  for (const family of STRUCTURAL_ANCHOR_FAMILIES) {
    if (!family.basenames.includes(basename)) {
      continue;
    }
    if (family.rootOnly && !isRootPath) {
      continue;
    }
    return family;
  }
  return null;
}

interface AnchorSignal {
  readonly family: AnchorFamily;
  readonly commits: HarvestedGitCommit[];
  readonly changedPaths: string[];
}

/** Groups changed anchor paths by family across the commit window. */
export function collectAnchorSignals(
  commits: readonly HarvestedGitCommit[],
): readonly AnchorSignal[] {
  const byFamily = new Map<string, { family: AnchorFamily; commits: HarvestedGitCommit[]; changedPaths: Set<string> }>();
  for (const commit of commits) {
    for (const changedPath of commit.changedPaths) {
      const family = classifyAnchorPath(changedPath);
      if (family === null) {
        continue;
      }
      const existing = byFamily.get(family.id);
      if (existing === undefined) {
        byFamily.set(family.id, {
          family,
          commits: [commit],
          changedPaths: new Set([changedPath]),
        });
        continue;
      }
      if (!existing.commits.some((entry) => entry.commitSha === commit.commitSha)) {
        existing.commits.push(commit);
      }
      existing.changedPaths.add(changedPath);
    }
  }
  return [...byFamily.values()]
    .map((entry) => ({
      family: entry.family,
      commits: [...entry.commits].sort((left, right) =>
        compareStrings(right.committedAtIso, left.committedAtIso),
      ),
      changedPaths: [...entry.changedPaths].sort(compareStrings),
    }))
    .sort((left, right) => compareStrings(left.family.id, right.family.id));
}

/** Returns `true` when the node's own prose names the anchor family. */
function nodeMentionsFamily(node: WikiNode, family: AnchorFamily): boolean {
  const haystack = `${node.title}\n${node.rawMarkdown}`.toLowerCase();
  for (const keyword of family.keywords) {
    if (haystack.includes(keyword)) {
      return true;
    }
  }
  for (const basename of family.basenames) {
    if (haystack.includes(basename)) {
      return true;
    }
  }
  return false;
}

/** Path scopes declared by a node. */
function nodePathScopes(node: WikiNode): readonly ScopeSelector[] {
  return node.scopes.filter((scope) => scope.startsWith("path:"));
}

/**
 * Detects structural doc staleness across a commit window.
 *
 * Deterministic ordering: findings sort by kind (`infra-anchor` before `scoped-churn`), then node
 * id, so repeated harvests over the same bundle produce byte-identical candidate order.
 */
export function detectStructuralDocStaleness(
  input: DetectStructuralDocStalenessInput,
): readonly StructuralDocStalenessFinding[] {
  if (input.commits.length === 0 || input.nodes.length === 0) {
    return [];
  }
  const minScopedChurnPaths = Math.max(
    1,
    Math.trunc(input.minScopedChurnPaths ?? STRUCTURAL_DOC_STALENESS_MIN_SCOPED_CHURN_PATHS),
  );
  const docs = input.nodes.filter(isLiveStructuralDocNode);
  const findings: StructuralDocStalenessFinding[] = [];
  const anchorSignals = collectAnchorSignals(input.commits);

  // 1. Infrastructure / configuration anchor churn.
  //
  // One finding per doc, aggregating every infrastructural commit in the window. When a commit
  // matches a doc (declared scope or mentioned family), *all* of that commit's anchor paths are
  // reported: a Vercel-to-Cloudflare migration is one change, and naming only `vercel.json` while
  // hiding the new `wrangler.jsonc` would send the reviewer looking in the wrong place.
  for (const node of docs) {
    const docPath = node.provenance.relativePath;
    const scopes = nodePathScopes(node);
    const contributingCommits: HarvestedGitCommit[] = [];
    const changedPaths = new Set<string>();
    const matchedScopes = new Set<ScopeSelector>();
    const families = new Set<string>();

    for (const commit of input.commits) {
      // A commit that edited the doc itself is a deliberate update, not staleness.
      if (commit.changedPaths.includes(docPath)) {
        continue;
      }
      const commitAnchorPaths = commit.changedPaths.filter(
        (changedPath) => classifyAnchorPath(changedPath) !== null,
      );
      if (commitAnchorPaths.length === 0) {
        continue;
      }
      let matchedThisCommit = false;
      for (const changedPath of commitAnchorPaths) {
        const family = classifyAnchorPath(changedPath);
        if (family === null) {
          continue;
        }
        const matchingScopes = scopes.filter((scope) => pathMatchesScope(scope, changedPath));
        if (matchingScopes.length === 0 && !nodeMentionsFamily(node, family)) {
          continue;
        }
        matchedThisCommit = true;
        changedPaths.add(changedPath);
        families.add(family.id);
        for (const scope of matchingScopes) {
          matchedScopes.add(scope);
        }
      }
      if (!matchedThisCommit) {
        continue;
      }
      contributingCommits.push(commit);
      // Report the commit's whole anchor delta, not just the family that matched this doc.
      for (const changedPath of commitAnchorPaths) {
        const family = classifyAnchorPath(changedPath);
        if (family === null) {
          continue;
        }
        changedPaths.add(changedPath);
        families.add(family.id);
      }
    }

    if (contributingCommits.length === 0) {
      continue;
    }
    contributingCommits.sort((left, right) => compareStrings(right.committedAtIso, left.committedAtIso));
    const commitShas = contributingCommits.map((commit) => commit.shortSha || commit.commitSha.slice(0, 7));
    const sortedPaths = [...changedPaths].sort(compareStrings);
    findings.push({
      kind: "infra-anchor",
      node,
      commits: contributingCommits,
      changedPaths: sortedPaths,
      matchedScopes: [...matchedScopes].sort(compareStrings),
      anchorFamilies: [...families].sort(compareStrings),
      summary:
        `Commit${commitShas.length === 1 ? "" : "s"} ${commitShas.map((sha) => `\`${sha}\``).join(", ")} ` +
        `changed ${pluralizeAbsolute(sortedPaths.length, "infrastructure anchor")} ` +
        `${sortedPaths.map((path) => `\`${path}\``).join(", ")} without touching \`${docPath}\`.`,
    });
  }

  // 2. Significant churn inside a doc's declared `path:` scopes.
  for (const node of docs) {
    const scopes = nodePathScopes(node);
    if (scopes.length === 0) {
      continue;
    }
    const docPath = node.provenance.relativePath;
    const contributingCommits: HarvestedGitCommit[] = [];
    const changedPaths = new Set<string>();
    const matchedScopes = new Set<ScopeSelector>();
    for (const commit of input.commits) {
      if (commit.changedPaths.includes(docPath)) {
        continue;
      }
      let matchesThisCommit = 0;
      for (const changedPath of commit.changedPaths) {
        if (changedPath === docPath) {
          continue;
        }
        const matching = scopes.filter((scope) => pathMatchesScope(scope, changedPath));
        if (matching.length === 0) {
          continue;
        }
        matchesThisCommit += 1;
        changedPaths.add(changedPath);
        for (const scope of matching) {
          matchedScopes.add(scope);
        }
      }
      if (matchesThisCommit >= minScopedChurnPaths) {
        contributingCommits.push(commit);
      }
    }
    if (contributingCommits.length === 0) {
      continue;
    }
    contributingCommits.sort((left, right) => compareStrings(right.committedAtIso, left.committedAtIso));
    const commitShas = contributingCommits.map((commit) => commit.shortSha || commit.commitSha.slice(0, 7));
    const sortedPaths = [...changedPaths].sort(compareStrings);
    const preview = sortedPaths.slice(0, 4).map((path) => `\`${path}\``).join(", ");
    findings.push({
      kind: "scoped-churn",
      node,
      commits: contributingCommits,
      changedPaths: sortedPaths,
      matchedScopes: [...matchedScopes].sort(compareStrings),
      anchorFamilies: [],
      summary:
        `${sortedPaths.length} file${sortedPaths.length === 1 ? "" : "s"} across ` +
        `${commitShas.map((sha) => `\`${sha}\``).join(", ")} changed inside the scopes of ` +
        `\`${docPath}\` (${preview}${sortedPaths.length > 4 ? ", …" : ""}) while the doc itself stayed untouched.`,
    });
  }

  // One finding per node, strongest kind wins (infra-anchor outranks scoped-churn).
  const byNode = new Map<string, StructuralDocStalenessFinding>();
  for (const finding of findings) {
    const existing = byNode.get(finding.node.id);
    if (existing === undefined || (existing.kind === "scoped-churn" && finding.kind === "infra-anchor")) {
      byNode.set(finding.node.id, finding);
    }
  }
  return [...byNode.values()].sort((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === "infra-anchor" ? -1 : 1;
    }
    return compareStrings(left.node.id, right.node.id);
  });
}

/* -------------------------------------------------------------------------------------------- */
/* Exact code-formatted symbol & file-path staleness (`WOS-208`)                                */
/* -------------------------------------------------------------------------------------------- */

/** Generic identifiers that must never trigger symbol-staleness false alarms. */
export const SYMBOL_STALENESS_STOP_IDENTIFIERS: ReadonlySet<string> = new Set([
  "args", "array", "async", "await", "body", "bool", "boolean", "byte", "call", "char",
  "class", "close", "code", "config", "const", "core", "data", "date", "default", "desc",
  "diff", "dir", "docs", "done", "edge", "enum", "error", "eval", "exec", "export", "false",
  "file", "flag", "from", "func", "function", "get", "head", "home", "hook", "host", "http",
  "id", "ids", "import", "index", "info", "init", "input", "interface", "item", "items",
  "json", "key", "keys", "kind", "len", "length", "line", "lines", "link", "links", "list",
  "load", "lock", "log", "logs", "main", "map", "meta", "mode", "name", "names", "next",
  "node", "nodes", "note", "notes", "null", "number", "object", "open", "option", "options",
  "output", "param", "params", "path", "paths", "plan", "port", "prev", "promise", "props",
  "pull", "push", "query", "read", "readonly", "record", "ref", "refs", "repo", "res",
  "result", "results", "return", "role", "root", "rule", "rules", "run", "save", "schema",
  "scope", "scopes", "send", "set", "size", "spec", "specs", "src", "start", "state",
  "status", "step", "stop", "store", "string", "sync", "tail", "task", "test", "tests",
  "text", "then", "this", "time", "title", "todo", "toml", "tool", "tools", "true", "type",
  "types", "undefined", "user", "val", "vals", "value", "values", "view", "void", "warn",
  "wiki", "work", "write", "yaml",
]);

/** Structured commit diff input consumed by {@link detectSymbolStaleness}. */
export interface SymbolStalenessCommitDiff {
  readonly commitSha: string;
  readonly deletedPaths?: readonly string[];
  readonly renamedPaths?: readonly { readonly from: string; readonly to: string }[];
  readonly changedPaths?: readonly string[];
  /** Unified diff text (`git log -p` or `git show`) used to detect removed exported symbols. */
  readonly diffText?: string;
}

/** Extracted backticked file paths and concrete code identifiers from a doc node. */
export interface ExtractedCodeReferences {
  readonly filePaths: readonly string[];
  readonly codeSymbols: readonly string[];
}

function stripFrontmatterForExtraction(rawMarkdown: string): string {
  if (!rawMarkdown.startsWith("---")) {
    return rawMarkdown;
  }
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(rawMarkdown);
  return match === null ? rawMarkdown : rawMarkdown.slice(match[0].length);
}

function normalizeRepoRelativePath(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//u, "").replace(/^\/+/u, "");
}

function isConcreteRepoFilePath(token: string): boolean {
  if (!token.includes("/") || token.includes("://") || /\s/u.test(token) || /[*?]/u.test(token)) {
    return false;
  }
  const normalized = normalizeRepoRelativePath(token);
  if (normalized.length < 4 || normalized.startsWith("http") || normalized.startsWith("mailto:")) {
    return false;
  }
  // Ignore bare scope prefixes or trailing slashes.
  if (normalized.endsWith("/") || normalized.startsWith("domain:") || normalized.startsWith("surface:") || normalized.startsWith("path:")) {
    return false;
  }
  return /^[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)+$/u.test(normalized);
}

function isConcreteCodeSymbol(token: string): boolean {
  if (token.length < 4) {
    return false;
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(token)) {
    return false;
  }
  const lower = token.toLowerCase();
  if (SYMBOL_STALENESS_STOP_IDENTIFIERS.has(lower)) {
    return false;
  }
  // Require identifier shape (camelCase, PascalCase, snake_case, UPPER_SNAKE, or >= 10 chars)
  // so short ordinary backticked English words never trigger false positives.
  const hasCamelOrPascal = /[a-z][A-Z]/u.test(token) || /^[A-Z][a-z]+[A-Z]/u.test(token);
  const hasUnderscore = token.includes("_");
  const isAllUpperSnake = /^[A-Z][A-Z0-9_]+$/u.test(token) && token.includes("_");
  return hasCamelOrPascal || hasUnderscore || isAllUpperSnake || token.length >= 10;
}

/**
 * Extracts explicit backticked repository file paths and concrete code identifiers from a live
 * `spec`, `architecture`, `playbook`, or `landmine` node.
 */
export function extractCodeReferences(node: WikiNode): ExtractedCodeReferences {
  const prose = `${node.title}\n${stripFrontmatterForExtraction(node.body || node.rawMarkdown)}`;
  // Strip fenced code blocks so large example snippets don't flood symbol extraction.
  const inlineProse = prose.replace(/```[\s\S]*?```/gu, " ");
  const filePaths = new Set<string>();
  const codeSymbols = new Set<string>();
  const backtickPattern = /`([^`\r\n]+)`/gu;
  for (const match of inlineProse.matchAll(backtickPattern)) {
    const raw = (match[1] ?? "").trim();
    if (raw.length === 0) {
      continue;
    }
    // Strip optional trailing call parens or line anchors (`foo()` -> `foo`, `a/b.ts#L10` -> `a/b.ts`).
    const cleanedPath = raw.replace(/#L\d+(?:-L?\d+)?$/u, "").replace(/:\d+(?::\d+)?$/u, "");
    if (isConcreteRepoFilePath(cleanedPath)) {
      filePaths.add(normalizeRepoRelativePath(cleanedPath));
      continue;
    }
    const cleanedSymbol = raw.replace(/\(\)$/u, "").trim();
    if (isConcreteCodeSymbol(cleanedSymbol)) {
      codeSymbols.add(cleanedSymbol);
    }
  }
  return {
    filePaths: [...filePaths].sort(compareStrings),
    codeSymbols: [...codeSymbols].sort(compareStrings),
  };
}

interface RemovedExportedSymbol {
  readonly symbol: string;
  readonly changedFilePath: string;
}

const EXPORT_DECL_PATTERN =
  /^export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\b/u;

function extractRemovedExportedSymbolsFromDiff(diffText: string): readonly RemovedExportedSymbol[] {
  const removed = new Map<string, string>();
  const added = new Set<string>();
  let currentFile = "";

  for (const rawLine of diffText.split(/\r?\n/u)) {
    if (rawLine.startsWith("diff --git ")) {
      const parts = rawLine.split(/\s+/u);
      const aPath = parts[2]?.replace(/^a\//u, "");
      if (aPath && aPath !== "/dev/null") {
        currentFile = normalizeRepoRelativePath(aPath);
      }
      continue;
    }
    if (rawLine.startsWith("--- ")) {
      const candidate = rawLine.slice(4).trim().replace(/^a\//u, "");
      if (candidate !== "/dev/null" && candidate.length > 0) {
        currentFile = normalizeRepoRelativePath(candidate);
      }
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("++")) {
      const match = EXPORT_DECL_PATTERN.exec(rawLine.slice(1).trim());
      if (match?.[1] !== undefined) {
        added.add(match[1]);
      }
      continue;
    }
    if (rawLine.startsWith("-") && !rawLine.startsWith("--")) {
      const match = EXPORT_DECL_PATTERN.exec(rawLine.slice(1).trim());
      const symbol = match?.[1];
      if (symbol !== undefined && isConcreteCodeSymbol(symbol) && !removed.has(symbol)) {
        removed.set(symbol, currentFile);
      }
    }
  }

  const results: RemovedExportedSymbol[] = [];
  for (const [symbol, changedFilePath] of removed.entries()) {
    if (!added.has(symbol)) {
      results.push({ symbol, changedFilePath });
    }
  }
  return results.sort((left, right) => compareStrings(left.symbol, right.symbol));
}

/**
 * Pure, offline exact symbol & file-path staleness check (`WOS-208`).
 *
 * Unlike multi-file scoped churn, even a 1-file rename/deletion or removed exported symbol
 * flags the exact describing live doc (`spec`, `architecture`, `playbook`, `landmine`).
 */
export function detectSymbolStaleness(input: {
  readonly nodes: readonly WikiNode[];
  readonly commitDiffs: readonly SymbolStalenessCommitDiff[];
}): readonly SymbolStalenessFinding[] {
  if (input.nodes.length === 0 || input.commitDiffs.length === 0) {
    return [];
  }
  const docs = input.nodes.filter(isLiveStructuralDocNode);
  const findings: SymbolStalenessFinding[] = [];
  const seen = new Set<string>();

  const pushFinding = (finding: SymbolStalenessFinding): void => {
    const key = `${finding.nodeId}\u0000${finding.symbolOrPath}\u0000${finding.commitSha}\u0000${finding.changeKind}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    findings.push(finding);
  };

  for (const diff of input.commitDiffs) {
    const shortSha = diff.commitSha.trim();
    if (shortSha.length === 0) {
      continue;
    }
    const deletedPaths = (diff.deletedPaths ?? []).map(normalizeRepoRelativePath).filter(Boolean);
    const renamedFromPaths = (diff.renamedPaths ?? [])
      .map((entry) => ({
        from: normalizeRepoRelativePath(entry.from),
        to: normalizeRepoRelativePath(entry.to),
      }))
      .filter((entry) => entry.from.length > 0);
    const changedSet = new Set([
      ...(diff.changedPaths ?? []).map(normalizeRepoRelativePath),
      ...deletedPaths,
      ...renamedFromPaths.flatMap((entry) => [entry.from, entry.to]),
    ]);
    const removedSymbols =
      diff.diffText && diff.diffText.length > 0
        ? extractRemovedExportedSymbolsFromDiff(diff.diffText)
        : [];

    if (deletedPaths.length === 0 && renamedFromPaths.length === 0 && removedSymbols.length === 0) {
      continue;
    }

    for (const node of docs) {
      const docPath = normalizeRepoRelativePath(node.provenance.relativePath);
      if (changedSet.has(docPath)) {
        continue;
      }
      const refs = extractCodeReferences(node);
      if (refs.filePaths.length === 0 && refs.codeSymbols.length === 0) {
        continue;
      }
      const refPathSet = new Set(refs.filePaths);
      const refSymbolSet = new Set(refs.codeSymbols);

      for (const deletedPath of deletedPaths) {
        if (refPathSet.has(deletedPath)) {
          pushFinding({
            nodeId: node.id,
            relativePath: docPath,
            symbolOrPath: deletedPath,
            matchKind: "file-path",
            changeKind: "deleted",
            commitSha: shortSha,
            changedFilePath: deletedPath,
          });
        }
      }

      for (const renamed of renamedFromPaths) {
        if (refPathSet.has(renamed.from)) {
          pushFinding({
            nodeId: node.id,
            relativePath: docPath,
            symbolOrPath: renamed.from,
            matchKind: "file-path",
            changeKind: "renamed",
            commitSha: shortSha,
            changedFilePath: renamed.to || renamed.from,
          });
        }
      }

      for (const removed of removedSymbols) {
        if (refSymbolSet.has(removed.symbol)) {
          pushFinding({
            nodeId: node.id,
            relativePath: docPath,
            symbolOrPath: removed.symbol,
            matchKind: "code-symbol",
            changeKind: "symbol-removed",
            commitSha: shortSha,
            changedFilePath: removed.changedFilePath || "(diff)",
          });
        }
      }
    }
  }

  return findings.sort((left, right) => {
    const byNode = compareStrings(left.nodeId, right.nodeId);
    if (byNode !== 0) return byNode;
    const bySymbol = compareStrings(left.symbolOrPath, right.symbolOrPath);
    if (bySymbol !== 0) return bySymbol;
    return compareStrings(left.commitSha, right.commitSha);
  });
}

function patchNeedsReviewFrontmatter(rawMarkdown: string): string {
  const opening = rawMarkdown.startsWith("---\n")
    ? 4
    : rawMarkdown.startsWith("---\r\n")
      ? 5
      : -1;
  if (opening === -1) {
    return rawMarkdown;
  }
  const closingMatch = /\r?\n---(?:\r?\n|$)/u.exec(rawMarkdown.slice(opening - 1));
  if (closingMatch === null) {
    return rawMarkdown;
  }
  const closeStart = opening - 1 + closingMatch.index;
  const frontmatter = rawMarkdown.slice(0, closeStart);
  const remainder = rawMarkdown.slice(closeStart);
  if (/^needs_review:[^\r\n]*$/mu.test(frontmatter)) {
    return `${frontmatter.replace(/^needs_review:[^\r\n]*$/mu, "needs_review: true")}${remainder}`;
  }
  if (/^status:[^\r\n]*$/mu.test(frontmatter)) {
    return `${frontmatter.replace(/^status:[^\r\n]*$/mu, (line) => `${line}\nneeds_review: true`)}${remainder}`;
  }
  return `${frontmatter.replace(/\r?\n$/u, "")}\nneeds_review: true${remainder.startsWith("\n") ? "" : "\n"}${remainder}`;
}

/**
 * Turns grouped {@link SymbolStalenessFinding}s into one `flag-needs-review` `ProposalSubmission`
 * per stale doc with commit SHA provenance (`WOS-208`).
 */
export function buildSymbolStalenessProposals(
  nodes: readonly WikiNode[],
  findings: readonly SymbolStalenessFinding[],
  options?: {
    readonly producerId?: string;
    readonly modelTier?: ProposalSubmission["modelTier"];
  },
): readonly ProposalSubmission[] {
  if (findings.length === 0) {
    return [];
  }
  const nodesById = new Map<string, WikiNode>();
  for (const node of nodes) {
    nodesById.set(node.id, node);
  }
  const byNode = new Map<string, SymbolStalenessFinding[]>();
  for (const finding of findings) {
    const bucket = byNode.get(finding.nodeId);
    if (bucket === undefined) {
      byNode.set(finding.nodeId, [finding]);
    } else {
      bucket.push(finding);
    }
  }

  const producerId = options?.producerId ?? "daily-harvester";
  const modelTier = options?.modelTier ?? "economy";
  const proposals: ProposalSubmission[] = [];

  for (const [nodeId, group] of [...byNode.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    const node = nodesById.get(nodeId);
    if (node === undefined || node.provenance?.inherited === true || !node.rawMarkdown.startsWith("---")) {
      continue;
    }
    const provenanceRefs: ProvenanceRef[] = [
      { uri: `wiki://${node.id}`, kind: "wiki-node" },
    ];
    const seenProvenance = new Set<string>([`wiki://${node.id}`]);
    const describe = (entry: SymbolStalenessFinding): string => {
      const sha = entry.commitSha.slice(0, 7);
      if (entry.changeKind === "renamed") {
        return `\`${entry.symbolOrPath}\` renamed to \`${entry.changedFilePath}\` (\`${sha}\`)`;
      }
      if (entry.changeKind === "deleted") {
        return `\`${entry.symbolOrPath}\` deleted (\`${sha}\`)`;
      }
      return `exported symbol \`${entry.symbolOrPath}\` removed from \`${entry.changedFilePath}\` (\`${sha}\`)`;
    };
    for (const entry of group) {
      const commitUri = `git://commit/${entry.commitSha}`;
      if (!seenProvenance.has(commitUri)) {
        seenProvenance.add(commitUri);
        provenanceRefs.push({ uri: commitUri, kind: "git-commit" });
      }
      const fileUri = `file://${entry.changedFilePath}`;
      if (entry.changedFilePath && entry.changedFilePath !== "(diff)" && !seenProvenance.has(fileUri)) {
        seenProvenance.add(fileUri);
        provenanceRefs.push({ uri: fileUri, kind: "file-path" });
      }
    }
    const changeSummary = group.slice(0, 4).map(describe).join("; ");
    proposals.push({
      operation: "flag-needs-review",
      targetNodeId: node.id,
      candidateNodeType: node.type,
      candidateEpistemicStatus: node.status,
      targetRelativePath: node.provenance.relativePath,
      baseContentSha256: node.provenance.contentSha256,
      proposedMarkdown: patchNeedsReviewFrontmatter(node.rawMarkdown),
      rationale:
        `Exact symbol/path staleness detected for \`${node.id}\`: ${changeSummary}` +
        `${group.length > 4 ? ` (+${group.length - 4} more)` : ""}. ` +
        `Flag this ${node.type} for review so references match landed code.`,
      producerId,
      modelTier,
      confidence: 0.9,
      scopes: node.scopes,
      provenanceRefs,
    });
  }
  return proposals;
}

const SYMBOL_STALENESS_GIT_TIMEOUT_MS = 3_000;
const SYMBOL_STALENESS_GIT_MAX_BUFFER = 2 * 1024 * 1024;

/**
 * Reads bounded recent Git commit diffs (`--name-status -p`) offline and fail-open so the Sweeper
 * can run {@link detectSymbolStaleness} without failing on non-Git folders or large histories.
 */
export function readSymbolStalenessDiffsFromGit(
  workspaceRoot: string,
  options?: {
    readonly canonicalRef?: string;
    readonly sinceCommitSha?: string | null;
    readonly limit?: number;
  },
): readonly SymbolStalenessCommitDiff[] {
  const limit = Math.max(1, Math.min(50, Math.trunc(options?.limit ?? 20)));
  const ref = options?.canonicalRef?.trim() || "HEAD";
  const rangeArgs =
    options?.sinceCommitSha && options.sinceCommitSha.trim().length > 0
      ? [`${options.sinceCommitSha.trim()}..${ref}`]
      : ["-n", String(limit), ref];
  try {
    const raw = execFileSync(
      "git",
      ["-C", workspaceRoot, "log", "--no-color", "--name-status", "-M", "--format=WIKIWIZ_COMMIT:%H", ...rangeArgs],
      {
        encoding: "utf8",
        timeout: SYMBOL_STALENESS_GIT_TIMEOUT_MS,
        maxBuffer: SYMBOL_STALENESS_GIT_MAX_BUFFER,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    const commits: Array<{
      commitSha: string;
      deletedPaths: string[];
      renamedPaths: Array<{ from: string; to: string }>;
      changedPaths: string[];
    }> = [];
    let current: (typeof commits)[number] | null = null;
    for (const line of raw.split(/\r?\n/u)) {
      if (line.startsWith("WIKIWIZ_COMMIT:")) {
        const sha = line.slice("WIKIWIZ_COMMIT:".length).trim();
        if (sha.length > 0) {
          current = { commitSha: sha, deletedPaths: [], renamedPaths: [], changedPaths: [] };
          commits.push(current);
        }
        continue;
      }
      if (current === null || line.trim().length === 0) {
        continue;
      }
      const cols = line.split("\t");
      const status = cols[0] ?? "";
      if (status.startsWith("D") && cols[1]) {
        const file = normalizeRepoRelativePath(cols[1]);
        current.deletedPaths.push(file);
        current.changedPaths.push(file);
      } else if (status.startsWith("R") && cols[1] && cols[2]) {
        const from = normalizeRepoRelativePath(cols[1]);
        const to = normalizeRepoRelativePath(cols[2]);
        current.renamedPaths.push({ from, to });
        current.changedPaths.push(from, to);
      } else if (cols[1]) {
        current.changedPaths.push(normalizeRepoRelativePath(cols[1]));
      }
    }

    // Fetch unified diff text only for modified source commits (bounded to limit).
    const results: SymbolStalenessCommitDiff[] = [];
    for (const commit of commits.slice(0, limit)) {
      let diffText: string | undefined;
      try {
        diffText = execFileSync(
          "git",
          ["-C", workspaceRoot, "show", "--no-color", "--format=", "--unified=0", commit.commitSha],
          {
            encoding: "utf8",
            timeout: SYMBOL_STALENESS_GIT_TIMEOUT_MS,
            maxBuffer: SYMBOL_STALENESS_GIT_MAX_BUFFER,
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true,
          },
        );
      } catch {
        diffText = undefined;
      }
      results.push({
        commitSha: commit.commitSha,
        deletedPaths: commit.deletedPaths,
        renamedPaths: commit.renamedPaths,
        changedPaths: commit.changedPaths,
        ...(diffText !== undefined ? { diffText } : {}),
      });
    }
    return results;
  } catch {
    return [];
  }
}
