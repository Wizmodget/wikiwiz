/**
 * Unit + Git integration tests for exact backticked symbol & file-path staleness (`WOS-208`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { WikiNode } from "../contracts/index.js";
import {
  buildSymbolStalenessProposals,
  detectSymbolStaleness,
  extractCodeReferences,
  readSymbolStalenessDiffsFromGit,
} from "./structural-staleness.js";

function makeDocNode(overrides: Partial<WikiNode> & { readonly id: string; readonly body: string }): WikiNode {
  const relPath = overrides.provenance?.relativePath ?? `wiki/specs/${overrides.id}.md`;
  const rawMarkdown =
    overrides.rawMarkdown ??
    [
      "---",
      `id: ${overrides.id}`,
      `type: ${overrides.type ?? "spec"}`,
      `status: ${overrides.status ?? "active-truth"}`,
      "owners: [team]",
      "scopes:",
      "  - path:packages/runtime/**",
      "---",
      "",
      `# ${overrides.title ?? overrides.id}`,
      "",
      overrides.body,
      "",
    ].join("\n");
  return {
    id: overrides.id,
    title: overrides.title ?? overrides.id,
    type: overrides.type ?? "spec",
    status: overrides.status ?? "active-truth",
    owners: ["team"],
    scopes: overrides.scopes ?? ["path:packages/runtime/**"],
    invariants: {},
    links: {},
    wikilinks: [],
    body: overrides.body,
    rawMarkdown,
    provenance: {
      workspaceId: "test-ws",
      vaultRole: "product-workspace",
      sourceRef: "refs/heads/main",
      relativePath: relPath,
      commitSha: "a".repeat(40),
      blobSha: "c".repeat(40),
      contentSha256: "b".repeat(64),
      inherited: false,
      ...overrides.provenance,
    },
  } as WikiNode;
}

describe("exact symbol & file-path staleness (WOS-208)", () => {
  it("extracts concrete paths and identifiers while ignoring generic stop words", () => {
    const node = makeDocNode({
      id: "spec-guardrail",
      body: [
        "Guardrails live in `packages/runtime/src/guardrail.ts` and call `parseWikiNode()`",
        "and `WikiWebShell`. Generic tokens like `config`, `index`, `id`, `name`, `test`,",
        "`main`, `src`, `data`, `value`, `type`, `status`, `error`, `result`, `options`,",
        "`params`, `args`, `node`, `item`, `list`, `map`, `set`, `get`, `run`, `init` are ignored.",
      ].join(" "),
    });

    const refs = extractCodeReferences(node);
    assert.deepEqual(refs.filePaths, ["packages/runtime/src/guardrail.ts"]);
    assert.deepEqual(refs.codeSymbols, ["WikiWebShell", "parseWikiNode"]);
  });

  it("flags a 1-file deletion, rename, or removed exported symbol and builds flag-needs-review proposal", () => {
    const node = makeDocNode({
      id: "spec-compiler",
      body: "Uses `packages/runtime/src/old-file.ts`, `packages/runtime/src/moved.ts`, and `openRecentChangesStore`.",
    });

    const findings = detectSymbolStaleness({
      nodes: [node],
      commitDiffs: [
        {
          commitSha: "1234567890abcdef1234567890abcdef12345678",
          deletedPaths: ["packages/runtime/src/old-file.ts"],
          renamedPaths: [
            { from: "packages/runtime/src/moved.ts", to: "packages/runtime/src/moved-v2.ts" },
          ],
          diffText: [
            "diff --git a/packages/core/src/storage/recent.ts b/packages/core/src/storage/recent.ts",
            "--- a/packages/core/src/storage/recent.ts",
            "+++ b/packages/core/src/storage/recent.ts",
            "-export function openRecentChangesStore(path: string) {",
            "+export function openAuditChangesStore(path: string) {",
          ].join("\n"),
        },
      ],
    });

    assert.equal(findings.length, 3);
    assert.deepEqual(
      findings.map((f) => `${f.matchKind}:${f.changeKind}:${f.symbolOrPath}`),
      [
        "code-symbol:symbol-removed:openRecentChangesStore",
        "file-path:renamed:packages/runtime/src/moved.ts",
        "file-path:deleted:packages/runtime/src/old-file.ts",
      ],
    );

    const proposals = buildSymbolStalenessProposals([node], findings);
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.operation, "flag-needs-review");
    assert.equal(proposals[0]!.targetNodeId, "spec-compiler");
    assert.ok(proposals[0]!.provenanceRefs.some((ref) => ref.kind === "git-commit" && ref.uri.includes("1234567890abcdef")));
    assert.match(proposals[0]!.proposedMarkdown, /^needs_review: true$/mu);
  });

  it("ignores commits that re-add the same exported symbol or only change generic tokens", () => {
    const node = makeDocNode({
      id: "spec-generic",
      body: "Uses `config`, `index`, and `stableExportName`.",
    });

    const findings = detectSymbolStaleness({
      nodes: [node],
      commitDiffs: [
        {
          commitSha: "abcdef1234567890abcdef1234567890abcdef12",
          diffText: [
            "--- a/src/foo.ts",
            "+++ b/src/foo.ts",
            "-export const config = 1;",
            "-export const index = 2;",
            "-export function stableExportName() {}",
            "+export function stableExportName(v = 2) {}",
          ].join("\n"),
        },
      ],
    });
    assert.deepEqual(findings, []);
  });

  it("reads deleted files and removed exports from a real Git repo commit", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-sym-stale-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "src", "helper.ts"),
        "export function legacyHelperFn(): number { return 1; }\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "feat: add helper"], { cwd: dir });

      fs.writeFileSync(
        path.join(dir, "src", "helper.ts"),
        "export function renamedHelperFn(): number { return 2; }\n",
        "utf8",
      );
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "refactor: rename helper export"], { cwd: dir });

      const diffs = readSymbolStalenessDiffsFromGit(dir, { limit: 5 });
      assert.ok(diffs.length >= 1);

      const node = makeDocNode({
        id: "spec-helper",
        body: "Calls `legacyHelperFn` from `src/helper.ts`.",
      });
      const findings = detectSymbolStaleness({ nodes: [node], commitDiffs: diffs });
      assert.equal(findings.length, 1);
      assert.equal(findings[0]!.symbolOrPath, "legacyHelperFn");
      assert.equal(findings[0]!.changeKind, "symbol-removed");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
