/**
 * Canonical wiki graph verifier (`WOS-9`, `wikiwiz verify`).
 *
 * Pure, deterministic validation of a `VaultSnapshot` against the locked
 * `wizos-core-v1` contracts (`packages/core/src/contracts/**`). The verifier never
 * touches Git or the filesystem: it consumes the snapshot produced by the vault
 * reader (plus the structural diagnostics the reader already collected) and adds
 * graph-level findings: ID uniqueness/parity, ontology enums, scope selectors,
 * invariant shapes, typed/prose link integrity, self-references, `supersedes`
 * cycles, and unmarked superseded targets.
 *
 * Diagnostic ownership:
 * - Load-time codes (`MISSING_MANIFEST`, `INVALID_MANIFEST`, `MISSING_WIKI_DIR`,
 *   `MISSING_FRONTMATTER`, `YAML_SYNTAX_ERROR`, `MISSING_NODE_ID`,
 *   `SHADOWED_INHERITED_NODE`, ...) are collected by the parser/vault reader and
 *   arrive in `snapshot.diagnostics` (preserved here in report order).
 * - Graph-level codes (`FILENAME_ID_MISMATCH`, `DUPLICATE_NODE_ID`,
 *   `BROKEN_TYPED_LINK`, `BROKEN_WIKILINK`, `SELF_REFERENTIAL_LINK`,
 *   `SUPERSEDES_CYCLE`, `UNMARKED_SUPERSEDED_TARGET`, ...) are recomputed here so
 *   the verifier also validates hand-built snapshots (tests, fixtures, proposals).
 *
 * A report is `ok` if and only if it contains no `error`-severity diagnostic;
 * warnings never fail the offline gate.
 */

import { performance } from "node:perf_hooks";

import {
  MAX_NAV_TITLE_CHARS,
  MAX_TOPIC_CHARS,
  isDeliveryState,
  isEpistemicStatus,
  isExternalWorkRefUri,
  isLinkVerb,
  isNodeType,
  parseScopeSelector,
} from "../contracts/index.js";
import type {
  GraphVerificationReport,
  NodeDiagnostic,
  NodeDiagnosticCode,
  NodeDiagnosticSeverity,
  VaultSnapshot,
  WikiNode,
} from "../contracts/index.js";

function nodeDiagnostic(
  code: NodeDiagnosticCode,
  severity: NodeDiagnosticSeverity,
  message: string,
  node?: Pick<WikiNode, "id" | "provenance">,
  line?: number,
): NodeDiagnostic {
  return {
    code,
    severity,
    message,
    ...(node !== undefined ? { nodeId: node.id, relativePath: node.provenance.relativePath } : {}),
    ...(line !== undefined ? { line } : {}),
  };
}

/** `"wiki/decisions/D001-x.md"` -> `"D001-x"`; `null` for non-`.md` paths. */
function expectedIdFromPath(relativePath: string): string | null {
  const segments = relativePath.split("/");
  const filename = segments[segments.length - 1] ?? "";
  return filename.endsWith(".md") ? filename.slice(0, -3) : null;
}

function isInvariantScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isValidInvariantValue(value: unknown): boolean {
  return Array.isArray(value) ? value.every(isInvariantScalar) : isInvariantScalar(value);
}

function isValidOwners(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((owner) => typeof owner === "string" && owner.trim().length > 0)
  );
}

/**
 * Finds distinct `supersedes` cycles (ignoring self-loops, already reported as
 * `SELF_REFERENTIAL_LINK` and external `work-ref` targets).
 *
 * Deterministic: nodes are visited in snapshot order, DFS stacks are replayed in
 * edge order, and duplicate cycles are de-duplicated by sorted-id key.
 */
function findSupersedesCycles(
  nodes: readonly WikiNode[],
  byId: ReadonlyMap<string, WikiNode>,
): readonly (readonly string[])[] {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) {
    const targets = node.links.supersedes;
    if (!Array.isArray(targets)) {
      continue;
    }
    adjacency.set(
      node.id,
      targets.filter(
        (target): target is string =>
          typeof target === "string" && target !== node.id && byId.has(target),
      ),
    );
  }

  const cycles: string[][] = [];
  const seenCycleKeys = new Set<string>();
  const visitState = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const visit = (id: string): void => {
    visitState.set(id, 1);
    stack.push(id);
    for (const target of adjacency.get(id) ?? []) {
      const targetState = visitState.get(target) ?? 0;
      if (targetState === 1) {
        const cycleStart = stack.indexOf(target);
        const cycle = stack.slice(cycleStart);
        const cycleKey = [...cycle].sort().join("\u0000");
        if (!seenCycleKeys.has(cycleKey)) {
          seenCycleKeys.add(cycleKey);
          cycles.push(cycle);
        }
      } else if (targetState === 0) {
        visit(target);
      }
    }
    stack.pop();
    visitState.set(id, 2);
  };

  for (const node of nodes) {
    if ((visitState.get(node.id) ?? 0) === 0) {
      visit(node.id);
    }
  }
  return cycles;
}

/**
 * Validates a vault snapshot's ontology, link graph, and lifecycle invariants.
 *
 * Never throws for malformed node data: every finding is a `NodeDiagnostic`.
 */
export function verifyGraph(snapshot: VaultSnapshot): GraphVerificationReport {
  const startedAt = performance.now();
  const diagnostics: NodeDiagnostic[] = [...snapshot.diagnostics];
  const nodes = snapshot.nodes;

  // Load-time diagnostics already describe per-file schema problems (the vault reader
  // surfaces parser findings). Re-deriving the same finding here would double-report it;
  // keep the load-time entry and suppress a graph-level duplicate with the same
  // (code, relativePath) identity. Verifier-only findings are never collapsed.
  const loadDiagnosticKeys = new Set(
    snapshot.diagnostics.map(
      (diagnostic) => `${diagnostic.code}\u0000${diagnostic.relativePath ?? ""}`,
    ),
  );
  const pushDiagnostic = (diagnostic: NodeDiagnostic): void => {
    const key = `${diagnostic.code}\u0000${diagnostic.relativePath ?? ""}`;
    if (loadDiagnosticKeys.has(key)) return;
    diagnostics.push(diagnostic);
  };

  // First occurrence of an ID wins for graph resolution; later duplicates are errors.
  const byId = new Map<string, WikiNode>();
  for (const node of nodes) {
    const firstPath = byId.get(node.id)?.provenance.relativePath;
    if (firstPath !== undefined) {
      pushDiagnostic(
        nodeDiagnostic(
          "DUPLICATE_NODE_ID",
          "error",
          `duplicate node id "${node.id}" (already declared by ${firstPath})`,
          node,
        ),
      );
    } else {
      byId.set(node.id, node);
    }

    const expectedId = expectedIdFromPath(node.provenance.relativePath);
    if (expectedId !== null && expectedId !== node.id) {
      pushDiagnostic(
        nodeDiagnostic(
          "FILENAME_ID_MISMATCH",
          "error",
          `frontmatter id "${node.id}" does not match filename id "${expectedId}"`,
          node,
        ),
      );
    }

    if (!isNodeType(node.type)) {
      pushDiagnostic(
        nodeDiagnostic(
          "INVALID_NODE_TYPE",
          "error",
          `invalid node type "${node.type}"; expected one of the 18 wizos-core-v1 types`,
          node,
        ),
      );
    }
    if (!isEpistemicStatus(node.status)) {
      pushDiagnostic(
        nodeDiagnostic(
          "INVALID_EPISTEMIC_STATUS",
          "error",
          `invalid epistemic status "${node.status}"`,
          node,
        ),
      );
    }
    if (node.delivery !== undefined && !isDeliveryState(node.delivery)) {
      pushDiagnostic(
        nodeDiagnostic(
          "INVALID_DELIVERY_STATE",
          "error",
          `invalid delivery state "${node.delivery}"`,
          node,
        ),
      );
    }
    if (node.navTitle !== undefined) {
      if (
        typeof node.navTitle !== "string" ||
        node.navTitle.trim().length === 0 ||
        /[\r\n]/u.test(node.navTitle) ||
        node.navTitle.trim().length > MAX_NAV_TITLE_CHARS
      ) {
        pushDiagnostic(
          nodeDiagnostic(
            "INVALID_NAV_TITLE",
            "error",
            `invalid nav_title "${String(node.navTitle)}"; expected a single-line string of 1..${MAX_NAV_TITLE_CHARS} chars`,
            node,
          ),
        );
      }
    }
    if (node.topic !== undefined) {
      if (
        typeof node.topic !== "string" ||
        node.topic.trim().length === 0 ||
        /[\r\n]/u.test(node.topic) ||
        node.topic.trim().length > MAX_TOPIC_CHARS
      ) {
        pushDiagnostic(
          nodeDiagnostic(
            "INVALID_TOPIC",
            "error",
            `invalid topic "${String(node.topic)}"; expected a single-line string of 1..${MAX_TOPIC_CHARS} chars`,
            node,
          ),
        );
      }
    }
    if (!isValidOwners(node.owners)) {
      pushDiagnostic(
        nodeDiagnostic(
          "INVALID_OWNERS",
          "error",
          "owners must be a non-empty array of non-empty strings",
          node,
        ),
      );
    }
    for (const selector of node.scopes) {
      if (typeof selector !== "string" || parseScopeSelector(selector) === null) {
        pushDiagnostic(
          nodeDiagnostic(
            "INVALID_SCOPE_SELECTOR",
            "error",
            `invalid scope selector "${String(selector)}"; expected "<path|gate|domain|surface|channel|persona>:<pattern>"`,
            node,
          ),
        );
      }
    }
    for (const [key, value] of Object.entries(node.invariants)) {
      if (!isValidInvariantValue(value)) {
        pushDiagnostic(
          nodeDiagnostic(
            "INVALID_INVARIANTS",
            "error",
            `invariant "${key}" must be a scalar or an array of scalars`,
            node,
          ),
        );
      }
    }
  }

  for (const node of byId.values()) {
    for (const [verb, targets] of Object.entries(node.links)) {
      if (!isLinkVerb(verb)) {
        pushDiagnostic(
          nodeDiagnostic("UNKNOWN_LINK_VERB", "error", `unknown link verb "${verb}"`, node),
        );
      }
      if (!Array.isArray(targets)) {
        pushDiagnostic(
          nodeDiagnostic(
            "INVALID_LINK_TARGET",
            "error",
            `links.${verb} must be an array of internal node ids or external work-ref URIs`,
            node,
          ),
        );
        continue;
      }
      for (const target of targets as readonly unknown[]) {
        if (typeof target !== "string" || target.trim().length === 0) {
          pushDiagnostic(
            nodeDiagnostic("INVALID_LINK_TARGET", "error", `links.${verb} has a non-string target`, node),
          );
          continue;
        }
        if (isExternalWorkRefUri(target)) {
          continue;
        }
        if (target === node.id) {
          pushDiagnostic(
            nodeDiagnostic(
              "SELF_REFERENTIAL_LINK",
              "error",
              `links.${verb} references its own node id "${node.id}"`,
              node,
            ),
          );
          continue;
        }
        if (!byId.has(target)) {
          pushDiagnostic(
            nodeDiagnostic(
              "BROKEN_TYPED_LINK",
              "error",
              `links.${verb} references missing node "${target}"`,
              node,
            ),
          );
        }
      }
    }

    for (const target of node.wikilinks as readonly unknown[]) {
      if (typeof target !== "string" || target.trim().length === 0) {
        pushDiagnostic(
          nodeDiagnostic("INVALID_LINK_TARGET", "error", "wikilink has a non-string target", node),
        );
        continue;
      }
      if (isExternalWorkRefUri(target)) {
        continue;
      }
      if (target === node.id) {
        pushDiagnostic(
          nodeDiagnostic(
            "SELF_REFERENTIAL_LINK",
            "error",
            `prose wikilink [[${target}]] references its own node id`,
            node,
          ),
        );
        continue;
      }
      if (!byId.has(target)) {
        pushDiagnostic(
          nodeDiagnostic("BROKEN_WIKILINK", "error", `prose wikilink [[${target}]] references missing node`, node),
        );
      }
    }
  }

  // `supersedes` must flip the older target to `status: superseded` (warning: the
  // graph is still valid, but a human/agent must complete the lifecycle transition).
  for (const node of byId.values()) {
    const targets = node.links.supersedes;
    if (!Array.isArray(targets)) {
      continue;
    }
    for (const target of targets) {
      if (typeof target !== "string" || isExternalWorkRefUri(target) || target === node.id) {
        continue;
      }
      const targetNode = byId.get(target);
      if (targetNode !== undefined && targetNode.status !== "superseded") {
        pushDiagnostic(
          nodeDiagnostic(
            "UNMARKED_SUPERSEDED_TARGET",
            "warning",
            `supersedes target "${target}" is still status "${targetNode.status}"; expected "superseded"`,
            node,
          ),
        );
      }
    }
  }

  const orderedNodes = nodes;
  for (const cycle of findSupersedesCycles(orderedNodes, byId)) {
    const [firstId] = cycle;
    const firstNode = firstId !== undefined ? byId.get(firstId) : undefined;
    pushDiagnostic(
      nodeDiagnostic(
        "SUPERSEDES_CYCLE",
        "error",
        `supersedes cycle detected: ${[...cycle, firstId ?? ""].join(" -> ")}`,
        firstNode,
      ),
    );
  }

  let typedEdgeCount = 0;
  let wikilinkCount = 0;
  for (const node of byId.values()) {
    for (const targets of Object.values(node.links)) {
      if (Array.isArray(targets)) {
        typedEdgeCount += targets.length;
      }
    }
    wikilinkCount += node.wikilinks.length;
  }

  return {
    ok: !diagnostics.some((diagnostic) => diagnostic.severity === "error"),
    workspaceId: snapshot.manifest.workspace.id,
    sourceRef: snapshot.sourceRef,
    commitSha: snapshot.commitSha,
    nodeCount: nodes.length,
    inheritedNodeCount: nodes.filter((node) => node.provenance.inherited).length,
    typedEdgeCount,
    wikilinkCount,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    diagnostics,
  };
}
