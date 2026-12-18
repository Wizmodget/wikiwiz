/**
 * Unit & adversarial tests for `workspace.configurePlanning` RPC and planner-agnostic
 * Two-Horizon `PreToolUse` guardrail behavior (`D016`, `WOS-111`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { parseWorkspaceManifest } from "@wikiwiz/core";
import {
  SessionGuardrailLedger,
  WorkspaceGuardrailIndex,
  createWikiWizHostService,
  evaluatePreToolGuardrail,
  isTrackerIssueCreationCall,
  isWikiWizRpcMethod,
  openWorkspaceRuntime,
} from "../src/index.js";

function createTempVault(extraManifestLines: readonly string[] = []): {
  readonly dir: string;
  readonly registryPath: string;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-planning-rpc-"));
  const registryDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-planning-reg-"));
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki", "notes"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: planner-test-vault",
      "  name: Planner Test Vault",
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
      ...extraManifestLines,
      "model_tiers:",
      "  frontier:",
      "    posture: Frontier",
      "  economy:",
      "    posture: Economy",
    ].join("\n") + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "notes", "note-seed.md"),
    [
      "---",
      "id: note-seed",
      "type: note",
      "status: exploratory",
      "owners: [team]",
      "scopes:",
      "  - domain:general",
      "---",
      "",
      "# Seed Note",
      "",
      "Initial note.",
      "",
    ].join("\n"),
    "utf8",
  );
  return { dir, registryPath: path.join(registryDir, "registry.json") };
}

describe("workspace.configurePlanning RPC", () => {
  it("registers workspace.configurePlanning in WIKIWIZ_RPC_METHODS and persists config to YAML", async () => {
    assert.equal(isWikiWizRpcMethod("workspace.configurePlanning"), true);

    const { dir, registryPath } = createTempVault();
    const handle = createWikiWizHostService({
      defaultWorkspacePath: dir,
      workspaceRegistryPath: registryPath,
    });
    try {
      const result = await handle.service["workspace.configurePlanning"](
        {
          workspacePath: dir,
          planning: {
            mode: "external-tracker",
            preset: "github-issues",
            trackerLabel: "GitHub Issues",
            uriSchemes: ["GitHub", "https"],
            issueKeyPrefixes: ["ENG"],
            teamKey: "ENG",
            mcpCreateTools: ["mcp__github__issue_write"],
            adapter: "none",
          },
        },
        {},
      );

      assert.equal(result.workspacePath, path.resolve(dir));
      assert.equal(result.configPath, path.join(path.resolve(dir), ".wikiwiz", "config.yaml"));
      assert.deepEqual(result.planning, {
        mode: "external-tracker",
        preset: "github-issues",
        trackerLabel: "GitHub Issues",
        uriSchemes: ["github", "https"],
        issueKeyPrefixes: ["ENG"],
        teamKey: "ENG",
        mcpCreateTools: ["mcp__github__issue_write"],
        adapter: "none",
      });
      assert.deepEqual(result.workspace.planning, result.planning);

      // On-disk YAML round-trips cleanly.
      const diskYaml = fs.readFileSync(result.configPath, "utf8");
      const parsed = parseWorkspaceManifest(diskYaml);
      assert.equal(parsed.diagnostics.length, 0);
      assert.deepEqual(parsed.manifest?.planning, result.planning);

      // Subsequent workspace.status surfaces the refreshed planning snapshot.
      const status = await handle.service["workspace.status"]({ workspacePath: dir }, {});
      assert.deepEqual(status.currentWorkspace.planning, result.planning);

      // Switching to knowledge-only updates on-disk YAML and runtime snapshot cleanly.
      const knowledgeOnly = await handle.service["workspace.configurePlanning"](
        {
          workspacePath: dir,
          planning: { mode: "knowledge-only", preset: "none" },
        },
        {},
      );
      assert.deepEqual(knowledgeOnly.planning, { mode: "knowledge-only", preset: "none" });
      assert.deepEqual(knowledgeOnly.workspace.planning, { mode: "knowledge-only", preset: "none" });
    } finally {
      handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.dirname(registryPath), { recursive: true, force: true });
    }
  });

  it("rejects unsafe URI schemes, invalid modes, and live adapters in knowledge-only mode", async () => {
    const { dir, registryPath } = createTempVault();
    const handle = createWikiWizHostService({
      defaultWorkspacePath: dir,
      workspaceRegistryPath: registryPath,
    });
    try {
      assert.throws(
        () =>
          handle.service["workspace.configurePlanning"](
            {
              workspacePath: dir,
              planning: { mode: "wiki-lightweight" as never },
            },
            {},
          ),
        /planning\.mode/u,
      );

      assert.throws(
        () =>
          handle.service["workspace.configurePlanning"](
            {
              workspacePath: dir,
              planning: { mode: "external-tracker", uriSchemes: ["javascript"] },
            },
            {},
          ),
        /forbids unsafe scheme/u,
      );

      assert.throws(
        () =>
          handle.service["workspace.configurePlanning"](
            {
              workspacePath: dir,
              planning: { mode: "knowledge-only", adapter: "linear" },
            },
            {},
          ),
        /cannot enable a live tracker adapter/u,
      );
    } finally {
      handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.dirname(registryPath), { recursive: true, force: true });
    }
  });
});

describe("planner-agnostic Two-Horizon PreToolUse gate", () => {
  it("silently skips tracker reminders in knowledge-only mode", () => {
    const { dir, registryPath } = createTempVault([
      "planning:",
      "  mode: knowledge-only",
      "  preset: none",
    ]);
    try {
      assert.equal(
        isTrackerIssueCreationCall(
          "mcp__linear__save_issue",
          { title: "New task" },
          { mode: "knowledge-only" },
        ),
        false,
      );

      const ledger = new SessionGuardrailLedger();
      const index = new WorkspaceGuardrailIndex({
        openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
      });

      const decision = evaluatePreToolGuardrail(
        {
          harness: "claude-code",
          sessionId: "sess-ko-1",
          workspacePath: dir,
          toolName: "mcp__linear__save_issue",
          category: "tracker-issue-create",
          arguments: { title: "New task" },
          targetPaths: [],
        },
        { ledger, index },
      );
      assert.equal(decision.kind, "allow");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.dirname(registryPath), { recursive: true, force: true });
    }
  });

  it("matches custom mcp_create_tools and formats a tracker-agnostic reminder once per session", () => {
    const { dir, registryPath } = createTempVault([
      "planning:",
      "  mode: external-tracker",
      "  preset: jira",
      "  tracker_label: Jira",
      "  mcp_create_tools:",
      "    - mcp__jira__create_issue",
      "    - mcp__notion__*create*",
    ]);
    try {
      const ledger = new SessionGuardrailLedger();
      const index = new WorkspaceGuardrailIndex({
        openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
      });

      const first = evaluatePreToolGuardrail(
        {
          harness: "claude-code",
          sessionId: "sess-jira-1",
          workspacePath: dir,
          toolName: "mcp__jira__create_issue",
          category: "other",
          arguments: { project: "ENG", summary: "Fix login timeout" },
          targetPaths: [],
        },
        { ledger, index },
      );
      assert.equal(first.kind, "deny");
      if (first.kind === "deny") {
        assert.equal(first.code, "WIKIWIZ_TWO_HORIZON_READ_REQUIRED");
        assert.match(first.reason, /Jira/u);
        assert.doesNotMatch(first.reason, /arch-federated-context-and-execution-seam/u);
      }

      // Second call in the same session passes cleanly.
      const second = evaluatePreToolGuardrail(
        {
          harness: "claude-code",
          sessionId: "sess-jira-1",
          workspacePath: dir,
          toolName: "mcp__notion__page_create",
          category: "other",
          arguments: { title: "Sprint bug" },
          targetPaths: [],
        },
        { ledger, index },
      );
      assert.equal(second.kind, "allow");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.dirname(registryPath), { recursive: true, force: true });
    }
  });
});
