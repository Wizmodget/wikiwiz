/**
 * Runtime integration tests for `WOS-208`:
 * - Plane A LLM semantic contradiction check in `metabolismRunNow` + clean offline degradation
 * - Quiet onboarding scanner discovery of `.cursor/rules/*.mdc`, `.github/copilot-instructions.md`,
 *   and top 5 active Git-churn directories
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  createNoopLlmAdapter,
  openWorkspaceRuntime,
  scanProjectForOnboarding,
} from "../src/index.js";
import type { WikiWizLlmAdapter } from "../src/llm.js";
import { metabolismRunNow } from "../src/service/metabolism.js";

function createTestVault(nodes: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-wos208-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: wos208-test",
      "  name: WOS-208 Test",
      "  role: product-workspace",
      "  nodes_dir: wiki",
      "storage:",
      "  canonical_ref: refs/heads/main",
      "  derived_index: .wikiwiz/index.sqlite",
      "  staging_store: .wikiwiz/staging.sqlite",
      "  telemetry_store: .wikiwiz/telemetry.sqlite",
      "ontology:",
      "  packs:",
      "    - wizos-core-v1",
      "planning:",
      "  mode: knowledge-only",
      "  preset: none",
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
    ].join("\n") + "\n",
    "utf8",
  );
  for (const [relPath, content] of Object.entries(nodes)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "WOS-208 Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "wos208@example.com"], { cwd: dir });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "chore: seed vault"], { cwd: dir });
  return dir;
}

describe("WOS-208 Sweeper semantic contradictions & onboarding scanner", () => {
  it("flags an implicit contradiction via mock Plane A LLM and degrades cleanly offline", async () => {
    const dir = createTestVault({
      "wiki/decisions/D010-storage.md": [
        "---",
        "id: D010-storage",
        "type: decision",
        "status: ratified-decision",
        "owners: [team]",
        "scopes:",
        "  - domain:storage",
        "---",
        "",
        "# D010: Always use SQLite sidecars",
        "",
        "Local sidecars must stay on SQLite.",
        "",
      ].join("\n"),
    });
    const runtime = openWorkspaceRuntime({ workspacePath: dir, mode: "worktree" });
    try {
      const prepared = runtime.prepare();
      prepared.stagingStore.submitProposal({
        operation: "create-node",
        targetNodeId: "note-switch-to-redis",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/notes/note-switch-to-redis.md",
        proposedMarkdown: [
          "---",
          "id: note-switch-to-redis",
          "type: note",
          "status: exploratory",
          "owners: [team]",
          "scopes:",
          "  - domain:storage",
          "---",
          "",
          "# Switch sidecars to Redis",
          "",
          "Replace SQLite sidecars with Redis.",
          "",
        ].join("\n"),
        rationale: "Proposed Redis migration",
        producerId: "manual",
        modelTier: "economy",
        scopes: ["domain:storage"],
        provenanceRefs: [],
      });

      // Offline sweep degrades cleanly with 0 contradictions and no errors.
      const offlineResult = await metabolismRunNow(
        runtime,
        { dryRun: true, noLinear: true },
        undefined,
        { llm: createNoopLlmAdapter() },
      );
      assert.equal(offlineResult.contradictionCount, 0);
      assert.equal(offlineResult.llmAvailable, false);

      // Mock Plane A LLM catches the implicit semantic contradiction.
      const mockLlm: WikiWizLlmAdapter = {
        isAvailable: () => true,
        resolveRoute: async () => ({ provider: "mock", model: "mock-1" }),
        complete: async () =>
          JSON.stringify({
            contradicts: true,
            severity: "high",
            explanation: "Proposal replaces SQLite sidecars with Redis, violating D010-storage.",
            suggestedResolution: "Either keep SQLite or formally supersede D010-storage.",
          }),
      };
      const llmResult = await metabolismRunNow(
        runtime,
        { dryRun: true, noLinear: true },
        undefined,
        { llm: mockLlm },
      );
      assert.equal(llmResult.llmAvailable, true);
      assert.equal(llmResult.contradictionCount, 1);
      assert.ok(
        llmResult.candidateProposals.some(
          (p) => p.operation === "flag-needs-review" && p.targetNodeId === "D010-storage",
        ),
      );
    } finally {
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("discovers .cursor/rules/*.mdc, .github/copilot-instructions.md, and top 5 git-churn dirs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-onboard-208-"));
    try {
      fs.mkdirSync(path.join(dir, ".cursor", "rules"), { recursive: true });
      fs.mkdirSync(path.join(dir, ".github"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, ".cursor", "rules", "architecture.mdc"),
        "Always validate input boundaries before writing sidecars.\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, ".cursor", "rules", "secret-token.mdc"),
        "NEVER_READ=super-secret-value\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, ".github", "copilot-instructions.md"),
        "Follow TypeScript strict mode across all packages.\n",
        "utf8",
      );

      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });

      for (const [subDir, count] of [
        ["packages/core", 4],
        ["packages/runtime", 3],
        ["packages/ui", 2],
        ["packages/cli", 1],
        ["docs", 1],
        ["scripts", 1],
      ] as const) {
        const abs = path.join(dir, subDir);
        fs.mkdirSync(abs, { recursive: true });
        for (let i = 0; i < count; i += 1) {
          fs.writeFileSync(path.join(abs, `file-${i}.ts`), `export const v${i} = ${i};\n`, "utf8");
        }
      }
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "chore: seed repo"], { cwd: dir });

      const result = scanProjectForOnboarding({ workspacePath: dir });
      const paths = result.sources.map((s) => s.relativePath);
      assert.ok(paths.includes(".cursor/rules/architecture.mdc"));
      assert.ok(paths.includes(".github/copilot-instructions.md"));
      assert.ok(!paths.includes(".cursor/rules/secret-token.mdc"), "secret filter must exclude *secret*");
      assert.ok(result.topChurnDirectories.length <= 5);
      assert.equal(result.topChurnDirectories[0], "packages/core");
      assert.equal(result.topChurnDirectories[1], "packages/runtime");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
