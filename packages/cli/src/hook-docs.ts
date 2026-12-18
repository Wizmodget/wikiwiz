/**
 * Cheap canonical-document recall for `wikiwiz hook stop` (`D015`).
 *
 * The `Stop` evaluator names the canonical docs a turn may have invalidated, but it is a pure
 * function: somebody has to hand it `{ nodeId, title, scopes }` records, and somebody has to widen
 * that list when the turn's only trace of intent is a commit message (`D015`: "naming those exact doc
 * IDs"). `wikiwiz_check` answers the same question with FTS recall inside the runtime service; a
 * `Stop` hook cannot afford that machinery, so this module keeps one narrow, deterministic substitute:
 *
 * 1. Read `<nodesDir>/<type-dir>/*.md` from the canonical primary vault the hook already resolved
 *    (`resolveCanonicalWorkspaceRoot` maps a `.worktrees/*` session back to it, `D008`).
 * 2. Parse each file with the same `@wikiwiz/core` `parseWikiNode` the compiler uses — no bespoke
 *    frontmatter regex, so block/inline YAML scope lists behave exactly as everywhere else.
 * 3. Keep `id` / `title` / `scopes` (for the evaluator's scope matching) plus a lowercased search text
 *    (for keyword recall).
 *
 * Recall is whole-word, deterministic, and capped: tokens come from the turn's changed paths, the
 * recent commit subjects, and the recent commit's paths, then rank docs by where the token landed
 * (id/title before body).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { parseWikiNode } from "@wikiwiz/core";
import type { ScopeSelector, WorkspaceManifest } from "@wikiwiz/core";
import type { StopHookCanonicalDoc } from "@wikiwiz/runtime";

/** Maximum documents scanned in one `Stop` hook (`> 10x` the current largest vault). */
export const STOP_HOOK_CANONICAL_DOC_SCAN_LIMIT = 2_000 as const;

/** Maximum keyword-recalled document IDs handed back to the continuation prose. */
export const STOP_HOOK_RECALL_MAX_DOCS = 8 as const;

/** Maximum distinct recall tokens considered (`24` keeps the word-boundary scan sub-millisecond). */
export const STOP_HOOK_RECALL_MAX_TOKENS = 24 as const;

/** Largest single node file read during the scan; anything bigger is skipped, never buffered. */
const MAX_NODE_FILE_BYTES = 512 * 1024;

/** Upper bound on the lowercased body text kept per document (memory + scan cost). */
const MAX_SEARCH_TEXT_CHARS = 16_000;

/**
 * Node statuses that never need a "please sync this doc" nudge.
 *
 * `needs-review` is already flagged for human attention, and `superseded` / `archived` documents are
 * deliberately frozen (`D003`).
 */
const NON_BINDING_STATUSES: ReadonlySet<string> = new Set([
  "needs-review",
  "superseded",
  "archived",
]);

/**
 * Path/format words that would match half the vault and therefore say nothing about relatedness.
 *
 * Kept deliberately small and literal: these are tokens an editor extension or a directory name
 * contributes, never a domain noun (`cloudflare`, `vercel`, `auth`, ... all survive).
 */
const RECALL_STOPWORDS: ReadonlySet<string> = new Set([
  "assets",
  "build",
  "config",
  "docs",
  "dist",
  "index",
  "json",
  "jsonc",
  "lib",
  "lock",
  "main",
  "modules",
  "node",
  "node_modules",
  "note",
  "notes",
  "package",
  "packages",
  "private",
  "public",
  "readme",
  "spec",
  "specs",
  "sqlite",
  "src",
  "staging",
  "telemetry",
  "test",
  "tests",
  "tsconfig",
  "types",
  "wiki",
  "wikiwiz",
  "yaml",
  "yml",
]);

/** One canonical document reduced to what the `Stop` hook and `doctor` probes need. */
export interface ScannedCanonicalDoc {
  readonly nodeId: string;
  readonly nodeType: string;
  readonly status: string;
  readonly hasInvariants: boolean;
  readonly title?: string;
  readonly scopes: readonly ScopeSelector[];
  /** Lowercased `id`, `title`, and (bounded) body — the keyword-recall haystack. */
  readonly searchText: string;
}

/** The evaluator-shaped view of {@link ScannedCanonicalDoc}. */
export function toStopHookCanonicalDoc(doc: ScannedCanonicalDoc): StopHookCanonicalDoc {
  return {
    nodeId: doc.nodeId,
    ...(doc.title !== undefined ? { title: doc.title } : {}),
    scopes: doc.scopes,
  };
}

function listMarkdownFiles(nodesDir: string): string[] {
  const files: string[] = [];
  let typeDirs: string[];
  try {
    typeDirs = fs.readdirSync(nodesDir).sort();
  } catch {
    return files;
  }
  for (const entry of typeDirs) {
    if (entry.length === 0 || entry.startsWith(".")) {
      continue;
    }
    const directory = path.join(nodesDir, entry);
    let names: string[];
    try {
      const stat = fs.statSync(directory);
      if (stat.isFile()) {
        if (entry.endsWith(".md")) {
          files.push(directory);
          if (files.length >= STOP_HOOK_CANONICAL_DOC_SCAN_LIMIT) {
            return files;
          }
        }
        continue;
      }
      if (!stat.isDirectory()) {
        continue;
      }
      names = fs.readdirSync(directory).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".md") || name.startsWith(".")) {
        continue;
      }
      files.push(path.join(directory, name));
      if (files.length >= STOP_HOOK_CANONICAL_DOC_SCAN_LIMIT) {
        return files;
      }
    }
  }
  return files;
}

/**
 * Scans the canonical documents of one vault.
 *
 * Never throws: an unreadable vault degrades to an empty list, which simply means the continuation
 * prose names the changed files without doc IDs.
 */
export function scanStopHookCanonicalDocs(input: {
  readonly workspacePath: string;
  /** Already-parsed `.wikiwiz/config.yaml` for this vault. */
  readonly manifest: WorkspaceManifest;
}): readonly ScannedCanonicalDoc[] {
  const nodesDir = path.resolve(
    input.workspacePath,
    input.manifest.workspace.nodesDir.replace(/^\.\/+/u, ""),
  );
  const documents: ScannedCanonicalDoc[] = [];
  for (const file of listMarkdownFiles(nodesDir)) {
    let raw: string;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_NODE_FILE_BYTES) {
        continue;
      }
      raw = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let parsed: ReturnType<typeof parseWikiNode>;
    try {
      parsed = parseWikiNode({
        rawMarkdown: raw,
        relativePath: path.relative(input.workspacePath, file).split(path.sep).join("/"),
        workspaceId: input.manifest.workspace.id,
        vaultRole: input.manifest.workspace.role,
        inherited: false,
        sourceRef: "worktree",
        commitSha: null,
        blobSha: null,
      });
    } catch {
      continue;
    }
    const node = parsed.node;
    if (node === null) {
      continue;
    }
    const status = typeof node.status === "string" ? node.status.trim().toLowerCase() : "";
    if (NON_BINDING_STATUSES.has(status)) {
      continue;
    }
    const title = typeof node.title === "string" && node.title.trim().length > 0 ? node.title : undefined;
    const searchText = `${node.id}\n${title ?? ""}\n${raw.slice(0, MAX_SEARCH_TEXT_CHARS)}`.toLowerCase();
    const hasInvariants =
      node.invariants !== undefined &&
      node.invariants !== null &&
      Object.keys(node.invariants).length > 0;
    documents.push({
      nodeId: node.id,
      nodeType: String(node.type),
      status,
      hasInvariants,
      ...(title !== undefined ? { title } : {}),
      scopes: (node.scopes ?? []) as readonly ScopeSelector[],
      searchText,
    });
  }
  return documents.sort((left, right) =>
    left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0,
  );
}

/**
 * Turns the turn's observable traces into whole-word recall tokens.
 *
 * Changed paths contribute their segments (`wrangler.jsonc` -> `wrangler`), commit subjects
 * contribute their words, and the same stoplist drops editor/format noise. Output is sorted and
 * capped so the recall pass is deterministic.
 */
export function stopHookRecallTokens(input: {
  readonly changedPaths: readonly string[];
  readonly commitSubjects?: readonly string[];
}): readonly string[] {
  const tokens = new Set<string>();
  const push = (value: string): void => {
    for (const raw of value.toLowerCase().split(/[^a-z0-9]+/u)) {
      if (raw.length < 4 || /^\d+$/u.test(raw) || RECALL_STOPWORDS.has(raw)) {
        continue;
      }
      tokens.add(raw);
      if (tokens.size >= STOP_HOOK_RECALL_MAX_TOKENS) {
        return;
      }
    }
  };
  for (const candidate of [...input.changedPaths, ...(input.commitSubjects ?? [])]) {
    push(candidate);
  }
  return [...tokens].sort();
}

function countOccurrences(haystack: string, token: string): number {
  let count = 0;
  let index = haystack.indexOf(token);
  while (index !== -1 && count < 3) {
    count += 1;
    index = haystack.indexOf(token, index + token.length);
  }
  return count;
}

/**
 * Ranks canonical documents by whole-word keyword overlap with the turn's tokens.
 *
 * A token found in the document ID or title weighs `2` (the doc is *about* it); a token found only in
 * the body weighs `1`. Ties break on node ID, so the continuation prose is reproducible.
 */
export function recallStopHookDocIds(
  documents: readonly ScannedCanonicalDoc[],
  tokens: readonly string[],
  options: { readonly max?: number } = {},
): readonly string[] {
  if (tokens.length === 0 || documents.length === 0) {
    return [];
  }
  const max = Math.max(1, Math.min(STOP_HOOK_RECALL_MAX_DOCS, options.max ?? STOP_HOOK_RECALL_MAX_DOCS));
  const scored: Array<{ readonly nodeId: string; readonly score: number }> = [];
  for (const doc of documents) {
    const identity = `${doc.nodeId}\n${doc.title ?? ""}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (countOccurrences(identity, token) > 0) {
        score += 2;
      } else if (countOccurrences(doc.searchText, token) > 0) {
        score += 1;
      }
    }
    if (score > 0) {
      scored.push({ nodeId: doc.nodeId, score });
    }
  }
  return scored
    .sort((left, right) =>
      left.score === right.score
        ? left.nodeId < right.nodeId
          ? -1
          : left.nodeId > right.nodeId
            ? 1
            : 0
        : right.score - left.score,
    )
    .slice(0, max)
    .map((entry) => entry.nodeId);
}
