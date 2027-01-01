/**
 * `home.bootstrap` Host handler (`WOS-58`, `src/host/service/home.ts`).
 *
 * Backs the one-click `Home` bootstrap in the reader (and any repository onboarding flow):
 * 1. Read canonical vault truth: `vision`, `principle`, `ratified-decision`, `shipped`
 *    `spec`/`architecture`, `strategic-bet`, and `non-goal` nodes, excluding `home` itself and any
 *    `superseded` / `archived` / `exploratory` / `hypothesis` node (`isEligibleHomeBootstrapNode`).
 * 2. With an active `ctx.llm` route, synthesize a cohesive `<= 350`-word narrative through the
 *    locked WOS-57 `buildHomeBootstrapPrompt` / `parseHomeBootstrapLlmOutput` pipeline.
 * 3. Offline (or when the model output violates the locked schema), return the deterministic
 *    4-section template from `buildDeterministicHomeMarkdown` so 1-click bootstrap always works.
 *
 * The returned `draftMarkdown` is never written by this handler: the UI stages it as a proposal
 * (`D003`) so a human ratifies the canonical `wiki/home.md` story.
 */

import type { NodeType, ScopeSelector, WikiNode } from "@wikiwiz/core";

import {
  buildDeterministicHomeMarkdown,
  countHomeMarkdownBodyWords,
  hasMissingHomeStorySections,
  hasTwoHorizonPmLeakage,
  isEligibleHomeBootstrapNode,
} from "../prompts.js";
import type { HomeBootstrapSourceNode } from "../prompts.js";
import { measureToolPrunerBudget } from "../contracts.js";
import {
  HOME_MAX_WORDS_BUDGET,
  HOME_NODE_ID,
  HOME_RELATIVE_PATH,
} from "../contracts.js";
import type { HomeBootstrapParams, HomeBootstrapResult } from "../contracts.js";
import { validationError } from "../errors.js";
import type { WikiWizLlmAdapter } from "../llm.js";
import { synthesizeHomeBootstrapDraft } from "../llm.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

/** Reason reported when `ctx.llm` is absent or advertises no provider route. */
export const HOME_BOOTSTRAP_OFFLINE_REASON =
  "No Host `ctx.llm` provider route is active; generated the deterministic 4-section Home draft." as const;

/** Reason reported when a route exists but produced no schema-valid `wiki/home.md` draft. */
export const HOME_BOOTSTRAP_LLM_REJECTED_REASON =
  "The Host model returned no schema-valid Home draft; generated the deterministic 4-section Home draft." as const;

/** Deterministic tie-break ordering: mirror the narrative order used by the prompt builders. */
const HOME_NODE_TYPE_PRIORITY: Readonly<Record<NodeType, number>> = {
  vision: 0,
  principle: 1,
  decision: 2,
  spec: 3,
  architecture: 4,
  "strategic-bet": 5,
  "non-goal": 6,
  note: 90,
  persona: 91,
  problem: 92,
  evidence: 93,
  metric: 94,
  playbook: 95,
  glossary: 96,
  "killed-approach": 97,
  landmine: 98,
  "env-fact": 99,
  "work-ref": 100,
};

/** Strips inline Markdown noise so a node's lead paragraph reads as a plain-English thesis. */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[\[([a-zA-Z0-9_./:-]+)\|([^\]]+)\]\]/gu, "$2")
    .replace(/\[\[([a-zA-Z0-9_./:-]+)\]\]/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Derives a node's thesis from its full (non-truncated) Markdown body: the first prose paragraph
 * that is not a heading, fenced code block, list, table, or blockquote.
 */
export function deriveHomeSourceThesis(node: Pick<WikiNode, "id" | "title" | "body">): string {
  for (const paragraph of node.body.split(/\r?\n[ \t]*\r?\n/u)) {
    const block = paragraph.trim();
    if (block.length === 0) {
      continue;
    }
    if (/^(?:#{1,6}\s|```|~~~|[-*+]\s|\d+[.)]\s|\||>)/u.test(block)) {
      continue;
    }
    const thesis = stripInlineMarkdown(block);
    if (thesis.length > 0) {
      return thesis;
    }
  }
  return stripInlineMarkdown(node.title) || node.id;
}

/** Deduplicates snapshot nodes by id, preferring the local node over an inherited override. */
function dedupeSnapshotNodes(nodes: readonly WikiNode[]): readonly WikiNode[] {
  const byId = new Map<string, WikiNode>();
  for (const node of nodes) {
    const existing = byId.get(node.id);
    if (existing === undefined || (existing.provenance.inherited && !node.provenance.inherited)) {
      byId.set(node.id, node);
    }
  }
  return [...byId.values()];
}

/** Maps canonical vault nodes into the `home.bootstrap` source list (eligible nodes only). */
export function selectHomeBootstrapSourceNodes(
  nodes: readonly WikiNode[],
): readonly HomeBootstrapSourceNode[] {
  return dedupeSnapshotNodes(nodes)
    .filter((node) =>
      isEligibleHomeBootstrapNode({
        id: node.id,
        type: node.type,
        status: node.status,
        ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
      }),
    )
    .sort((left, right) => {
      const priority =
        (HOME_NODE_TYPE_PRIORITY[left.type] ?? 50) - (HOME_NODE_TYPE_PRIORITY[right.type] ?? 50);
      return priority !== 0 ? priority : left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    })
    .map((node) => ({
      id: node.id,
      title: node.title,
      ...(node.navTitle !== undefined ? { navTitle: node.navTitle } : {}),
      type: node.type,
      status: node.status,
      ...(node.delivery !== undefined ? { delivery: node.delivery } : {}),
      thesis: deriveHomeSourceThesis(node),
    }));
}

/**
 * Trims a deterministic `wiki/home.md` draft to the `D009` word ceiling by shortening the longest
 * prose blocks at sentence (then word) boundaries, always preserving the four canonical headings.
 */
export function fitHomeMarkdownToWordBudget(markdown: string, maxWords: number): string {
  if (countHomeMarkdownBodyWords(markdown) <= maxWords) {
    return markdown;
  }
  const frontmatterMatch = /^(---\r?\n[\s\S]*?\r?\n---\r?\n?)/u.exec(markdown);
  const frontmatter = frontmatterMatch?.[1] ?? "";
  const body = frontmatter.length > 0 ? markdown.slice(frontmatter.length) : markdown;
  const blocks = body
    .split(/\r?\n[ \t]*\r?\n/u)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);

  const isProseBlock = (block: string): boolean => !/^#{1,6}\s/u.test(block) && !/^```/u.test(block);
  let guard = 0;
  while (countHomeMarkdownBodyWords(`${frontmatter}${blocks.join("\n\n")}`) > maxWords) {
    guard += 1;
    if (guard > 120) {
      break;
    }
    let target = -1;
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index]!;
      if (!isProseBlock(block) || block.length === 0) {
        continue;
      }
      if (target === -1 || block.length > blocks[target]!.length) {
        target = index;
      }
    }
    if (target === -1) {
      break;
    }
    const block = blocks[target]!;
    const sentences = block
      .split(/(?<=[.!?।॥؟])\s+|(?<=[。！？])\s*/u)
      .filter((sentence) => sentence.length > 0);
    if (sentences.length > 1) {
      sentences.pop();
      blocks[target] = sentences.join(" ");
      continue;
    }
    const words = block.split(/\s+/u);
    if (words.length <= 3) {
      blocks[target] = "";
      continue;
    }
    blocks[target] = words.slice(0, Math.max(3, Math.ceil(words.length * 0.75))).join(" ");
  }

  return `${frontmatter}${blocks.join("\n\n")}\n`;
}

function resolveOptionalWorkspaceName(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validationError("home.bootstrap `workspaceName` must be a non-empty string when provided.", {
      workspaceName: value,
    });
  }
  return value.trim();
}

function defaultScopesForWorkspace(): readonly ScopeSelector[] {
  return ["domain:context-management"] as ScopeSelector[];
}

function finalizeHomeBootstrap(
  provisional: Omit<HomeBootstrapResult, "prunerBudget">,
): HomeBootstrapResult {
  const measured: HomeBootstrapResult = {
    ...provisional,
    prunerBudget: measureToolPrunerBudget(""),
  };
  return {
    ...measured,
    prunerBudget: measureToolPrunerBudget(JSON.stringify(measured)),
  };
}

export async function homeBootstrap(
  runtime: WorkspaceRuntime,
  params: HomeBootstrapParams,
  signal: AbortSignal | undefined,
  llm: WikiWizLlmAdapter | undefined,
): Promise<HomeBootstrapResult> {
  assertNotAborted(signal);
  const workspaceNameOverride = resolveOptionalWorkspaceName(params.workspaceName);

  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  const snapshot = prepared.snapshot;
  const workspaceId = snapshot.manifest.workspace.id;
  const workspaceName =
    workspaceNameOverride ?? (snapshot.manifest.workspace.name.trim() || workspaceId);

  const existingHome = snapshot.nodes.find((node) => node.id === HOME_NODE_ID);
  const owners =
    existingHome !== undefined && existingHome.owners.length > 0
      ? existingHome.owners
      : (["team"] as const);
  const scopes =
    existingHome !== undefined && existingHome.scopes.length > 0
      ? existingHome.scopes
      : defaultScopesForWorkspace();

  const sourceNodes = selectHomeBootstrapSourceNodes(snapshot.nodes);
  const sourceNodeIds = sourceNodes.map((node) => node.id);
  const validNodeIds = dedupeSnapshotNodes(snapshot.nodes).map((node) => node.id);
  const derivesFromIds = sourceNodeIds.slice(0, 6);

  const promptInput = {
    workspaceId,
    workspaceName,
    owners,
    scopes,
    nodes: sourceNodes,
    maxWords: HOME_MAX_WORDS_BUDGET,
  } as const;

  const buildDeterministic = (reason?: string): HomeBootstrapResult => {
    const draftMarkdown = fitHomeMarkdownToWordBudget(
      buildDeterministicHomeMarkdown(promptInput),
      HOME_MAX_WORDS_BUDGET,
    );
    return finalizeHomeBootstrap({
      workspaceId,
      targetNodeId: HOME_NODE_ID,
      targetRelativePath: HOME_RELATIVE_PATH,
      draftMarkdown,
      synthesisMode: "deterministic-template",
      sourceNodeCount: sourceNodes.length,
      sourceNodeIds,
      wordCount: countHomeMarkdownBodyWords(draftMarkdown),
      ...(reason !== undefined ? { reason } : {}),
    });
  };

  if (llm === undefined || !llm.isAvailable()) {
    return buildDeterministic(HOME_BOOTSTRAP_OFFLINE_REASON);
  }

  let draft: string | null = null;
  try {
    draft = await synthesizeHomeBootstrapDraft(llm, promptInput, {
      validNodeIds,
      defaultOwners: owners,
      defaultScopes: scopes,
      derivesFromIds,
      maxWords: HOME_MAX_WORDS_BUDGET,
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch {
    draft = null;
  }
  assertNotAborted(signal);

  if (
    draft === null ||
    hasMissingHomeStorySections(draft).length > 0 ||
    hasTwoHorizonPmLeakage(draft) ||
    countHomeMarkdownBodyWords(draft) > HOME_MAX_WORDS_BUDGET
  ) {
    return buildDeterministic(HOME_BOOTSTRAP_LLM_REJECTED_REASON);
  }

  return finalizeHomeBootstrap({
    workspaceId,
    targetNodeId: HOME_NODE_ID,
    targetRelativePath: HOME_RELATIVE_PATH,
    draftMarkdown: draft,
    synthesisMode: "llm",
    sourceNodeCount: sourceNodes.length,
    sourceNodeIds,
    wordCount: countHomeMarkdownBodyWords(draft),
  });
}
