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

import type { HarvestedGitCommit, ScopeSelector, WikiNode } from "../contracts/index.js";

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
