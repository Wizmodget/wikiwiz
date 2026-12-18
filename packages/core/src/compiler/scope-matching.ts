/**
 * Deterministic scope-selector parsing and bidirectional glob matching (`WOS-11` Stage 2).
 *
 * `spec-node-anatomy-and-ontology` §3 defines six namespaced selector families. The compiler
 * matches a caller selector against a node selector when BOTH sides may carry a glob:
 *
 * - `path:<glob>` — matched bidirectionally with `path.posix.matchesGlob` (either the node
 *   pattern matches the caller path, or the caller pattern matches the node path). This is
 *   what lets a session declaring `path:App/AdBanner.swift` pick up a landmine scoped to
 *   `path:App/*.swift`, and vice versa.
 * - `gate:` / `domain:` / `surface:` / `channel:` / `persona:` — exact or glob on the pattern
 *   segment, using the same bidirectional `matchesGlob` comparison.
 *
 * Matching never throws on hostile patterns; a selector that cannot be parsed is ignored.
 */

import * as path from "node:path";

import { parseScopeSelector } from "../contracts/ontology.js";
import type { ParsedScopeSelector, ScopeNamespace, ScopeSelector } from "../contracts/ontology.js";

/**
 * Normalizes the pattern segment of a selector before globbing.
 *
 * `path:` patterns are repository/vault-root relative POSIX globs, so Windows separators and
 * leading `./` / `/` are stripped. Non-path namespaces are trimmed only.
 */
function normalizePattern(namespace: ScopeNamespace, pattern: string): string {
  let normalized = pattern.trim().replace(/\\/gu, "/");
  if (namespace === "path") {
    while (normalized.startsWith("./")) {
      normalized = normalized.slice(2);
    }
    normalized = normalized.replace(/^\/+/u, "");
  }
  return normalized;
}

/** `path.posix.matchesGlob`, but hostile/unsupported patterns degrade to `false`. */
function safeMatchesGlob(candidate: string, pattern: string): boolean {
  if (typeof path.posix.matchesGlob !== "function") {
    // `path.posix.matchesGlob` landed in Node.js 22.5.0. Failing loudly is deliberate: a
    // silent `false` would turn every scope join into a context miss with no diagnostic.
    throw new Error(
      "[wikiwiz] context.compile requires Node.js >=22.16.0 " +
        "(path.posix.matchesGlob is unavailable in this runtime). " +
        "Download Node.js at https://nodejs.org/en/download.",
    );
  }
  try {
    return path.posix.matchesGlob(candidate, pattern);
  } catch {
    return false;
  }
}

/**
 * Parses caller selectors in caller order, dropping unparsable or duplicate entries.
 * Deterministic: the returned order is exactly the first-seen caller order.
 */
export function parseScopeSelectors(raw: readonly string[]): readonly ParsedScopeSelector[] {
  const parsed: ParsedScopeSelector[] = [];
  const seen = new Set<string>();
  for (const selector of raw) {
    const candidate = parseScopeSelector(selector);
    if (candidate === null || seen.has(candidate.raw)) {
      continue;
    }
    seen.add(candidate.raw);
    parsed.push(candidate);
  }
  return parsed;
}

/**
 * Whether a caller scope selector matches a node scope selector in either direction.
 *
 * Namespaces must match exactly; patterns are compared as globs both ways so a broader node
 * scope (`path:App/*.swift`) and a broader caller scope (`domain:monetization*`) both join.
 */
export function scopeSelectorsMatch(
  caller: ParsedScopeSelector,
  node: ParsedScopeSelector,
): boolean {
  if (caller.namespace !== node.namespace) {
    return false;
  }
  const callerPattern = normalizePattern(caller.namespace, caller.pattern);
  const nodePattern = normalizePattern(node.namespace, node.pattern);
  if (callerPattern.length === 0 || nodePattern.length === 0) {
    return false;
  }
  return (
    safeMatchesGlob(callerPattern, nodePattern) || safeMatchesGlob(nodePattern, callerPattern)
  );
}

/**
 * Returns the caller selectors that join with at least one of the node's selectors, in caller
 * order. The result is exactly the `CompiledNodeMatchReason.matchedScopes` payload for Stage 2.
 */
export function matchNodeScopes(
  callerScopes: readonly ParsedScopeSelector[],
  nodeScopes: readonly ScopeSelector[],
): readonly ScopeSelector[] {
  if (callerScopes.length === 0 || nodeScopes.length === 0) {
    return [];
  }
  const matched: ScopeSelector[] = [];
  for (const caller of callerScopes) {
    for (const rawNodeScope of nodeScopes) {
      const nodeScope = parseScopeSelector(rawNodeScope);
      if (nodeScope === null) {
        continue;
      }
      if (scopeSelectorsMatch(caller, nodeScope)) {
        matched.push(caller.raw);
        break;
      }
    }
  }
  return matched;
}
