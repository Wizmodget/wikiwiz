/**
 * Conformance & unit tests for `WOS-189`:
 * 1. Once-per-session `PreToolUse` tracker write/triage mutation gate (`CreateIssue`, `UpdateIssue`,
 *    `BulkUpdateIssue`, `PostComment`, `save_issue`, `issue_write`, GitHub/Jira mutations) while
 *    strictly preserving `D008 pre_execute_unguarded_zero_friction: true` on read-only tracker tools
 *    (`ListIssues`, `RetrieveEntities`, `ListProjects`, `ListTeams`, `get_issue`, `search_issues`).
 * 2. Backward compatibility of create-only `isTrackerIssueCreationCall` (`WOS-188`).
 * 3. Resolved `workspace_path` surfaced in the `SessionStart` Turn-1 Tripwire Map while staying
 *    strictly `<= 250` UTF-8 tokens (`D008 turn1_domain_map_max_tokens=250`) at 20 and 2,000 docs
 *    for both `in-repo` and `managed-separate` vaults.
 * 4. Locked `WOS-174` per-worktree commit-gate scoping seam (`resolveWorktreeCommitGateScope`,
 *    `formatScopedPendingEditKey`, `parseScopedPendingEditKey`, `pendingEditMatchesWorktreeScope`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";

import {
  PRIMARY_WORKTREE_KEY,
  SESSION_START_TRIPWIRE_MAX_TOKENS,
  SessionGuardrailLedger,
  WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
  WorkspaceGuardrailIndex,
  buildWikiWizTripwireCatalog,
  classifyTrackerMutationCall,
  deriveManagedVaultPath,
  estimateUtf8Tokens,
  evaluatePreToolGuardrail,
  evaluateSessionStartTripwire,
  formatScopedPendingEditKey,
  formatStaticTurn1TripwireMap,
  isTrackerIssueCreationCall,
  isTrackerMutationCall,
  normalizeExternalPreToolPayload,
  openWorkspaceRuntime,
  parseScopedPendingEditKey,
  pathIsCoveredByCheckEntry,
  pendingEditMatchesWorktreeScope,
  resolveCanonicalProjectRoot,
  resolveWorktreeCommitGateScope,
  writeStorageBindings,
} from "../src/index.js";
import { seedVault } from "./support/vault-fixture.js";

describe("WOS-189 — tracker write/triage mutation classification (preserving D008 zero-friction)", () => {
  it("classifies create vs triage mutations while keeping isTrackerIssueCreationCall create-only", () => {
    const createCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["mcp__linear_linear__CreateIssue", { team: "WizOS", title: "[Triage] Bug" }],
      ["mcp_linear_linear_CreateIssue", { team: "WizOS", title: "[Triage] Bug" }],
      ["mcp__linear__save_issue", { team: "WizOS", title: "[Triage] Bug" }],
      ["mcp__github__issue_write", { method: "create", title: "New GH issue" }],
      ["mcp__github__create_issue", { title: "New GH issue" }],
      ["mcp__atlassian__createJiraIssue", { project: "ENG", summary: "New Jira" }],
    ];
    for (const [toolName, args] of createCases) {
      assert.equal(isTrackerIssueCreationCall(toolName, args), true, `${toolName} must remain create`);
      assert.equal(classifyTrackerMutationCall(toolName, args), "create", `${toolName} -> create`);
      assert.equal(isTrackerMutationCall(toolName, args), true, `${toolName} -> mutation`);
    }

    const triageMutationCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["mcp__linear_linear__UpdateIssue", { id: "WOS-189", state: "In Progress" }],
      ["mcp_linear_linear_UpdateIssue", { id: "WOS-189", state: "In Progress" }],
      ["mcp__linear__update_issue", { id: "WOS-189", title: "Refined" }],
      ["mcp__linear_linear__BulkUpdateIssue", { ids: ["WOS-189", "WOS-174"] }],
      ["mcp_linear_linear_BulkUpdateIssue", { ids: ["WOS-189"] }],
      ["mcp__linear_linear__PostComment", { issueId: "WOS-189", body: "Triage note" }],
      ["mcp_linear_linear_PostComment", { issueId: "WOS-189", body: "Triage note" }],
      ["mcp__linear__create_comment", { issueId: "WOS-189", body: "Comment" }],
      ["mcp__linear_linear__EditComment", { id: "c-1", body: "Edited" }],
      ["mcp__linear__save_issue", { id: "WOS-189", state: "Done" }],
      ["mcp__github__issue_write", { method: "update", issue_number: 42, state: "closed" }],
      ["mcp__github__update_issue", { issue_number: 42, title: "Updated" }],
      ["mcp__github__add_issue_comment", { issue_number: 42, body: "Triage comment" }],
      ["mcp_github_add_issue_comment", { issue_number: 42, body: "Triage comment" }],
      ["mcp__jira__update_issue", { issueKey: "ENG-1", summary: "Updated" }],
      ["mcp__atlassian__editJiraIssue", { issueIdOrKey: "ENG-1" }],
      ["mcp__atlassian__addCommentToJiraIssue", { issueIdOrKey: "ENG-1", body: "Note" }],
      ["mcp__jira__transition_issue", { issueKey: "ENG-1", transition: "In Progress" }],
    ];
    for (const [toolName, args] of triageMutationCases) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, args),
        false,
        `WOS-188 create-only contract: ${toolName} must remain false for isTrackerIssueCreationCall`,
      );
      assert.equal(
        classifyTrackerMutationCall(toolName, args),
        "triage-mutation",
        `${toolName} -> triage-mutation`,
      );
      assert.equal(isTrackerMutationCall(toolName, args), true, `${toolName} -> mutation`);
    }
  });

  it("never matches read-only tracker tools, unrelated MCP servers, malformed args, or knowledge-only mode", () => {
    const readOnlyTools = [
      "mcp__linear_linear__ListIssues",
      "mcp_linear_linear_ListIssues",
      "mcp__linear_linear__RetrieveEntities",
      "mcp_linear_linear_RetrieveEntities",
      "mcp__linear_linear__ListProjects",
      "mcp__linear_linear__ListTeams",
      "mcp__linear__get_issue",
      "mcp__linear__list_issues",
      "mcp__linear__search_issues",
      "mcp__github__list_issues",
      "mcp__github__get_issue",
      "mcp__github__search_issues",
      "mcp__github__list_comments",
      "mcp__jira__search_issues",
      "mcp__atlassian__getJiraIssue",
      "mcp__other__UpdateIssue",
      "mcp__other__PostComment",
      "mcp__wikiwiz__wikiwiz_check",
      "read_file",
    ];
    for (const toolName of readOnlyTools) {
      assert.equal(isTrackerMutationCall(toolName, { team: "WizOS" }), false, `${toolName} must stay unguarded`);
    }

    // Fail-open on null / malformed arguments (`D013`).
    assert.equal(isTrackerMutationCall("mcp__linear_linear__UpdateIssue", null), false);
    assert.equal(isTrackerMutationCall("mcp__linear_linear__PostComment", "{bad-json"), false);

    // `knowledge-only` opts out completely.
    assert.equal(
      isTrackerMutationCall(
        "mcp__linear_linear__UpdateIssue",
        { id: "WOS-1" },
        { mode: "knowledge-only" },
      ),
      false,
    );
    assert.equal(
      isTrackerMutationCall(
        "mcp__linear_linear__PostComment",
        { issueId: "WOS-1", body: "Hi" },
        { mode: "knowledge-only" },
      ),
      false,
    );

    // Configured `planning.mcpCreateTools` restricts triage mutations to configured tracker families.
    const linearOnlyPlanning = {
      mode: "external-tracker" as const,
      mcpCreateTools: ["mcp__linear_linear__CreateIssue"],
    };
    assert.equal(
      isTrackerMutationCall("mcp__linear_linear__UpdateIssue", { id: "WOS-1" }, linearOnlyPlanning),
      true,
    );
    assert.equal(
      isTrackerMutationCall("mcp__github__update_issue", { issue_number: 1 }, linearOnlyPlanning),
      false,
    );
  });
});

describe("WOS-189 — PreToolUse triage & planning enforcement", () => {
  it("gates UpdateIssue, PostComment, BulkUpdateIssue, and CreateIssue once until wikiwiz_check runs, while read-only tools never block", (t) => {
    const vault = seedVault(t, {
      workspaceId: "wos189-triage",
      name: "WOS-189 Triage Vault",
      nodes: [
        {
          id: "arch-federated-context-and-execution-seam",
          title: "Federated context seam",
          type: "architecture",
          scopes: ["domain:context-management"],
        },
        {
          id: "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
          title: "D009 Two-Horizon seam",
          type: "decision",
          status: "ratified-decision",
          scopes: ["domain:context-management"],
        },
        {
          id: "landmine-triage-guardrail",
          title: "Triage guardrail",
          type: "landmine",
          scopes: ["path:packages/runtime/**"],
        },
      ],
    });

    const cases = [
      {
        label: "direct UpdateIssue",
        raw: {
          tool_name: "mcp__linear_linear__UpdateIssue",
          tool_input: { id: "WOS-189", state: "In Progress" },
          cwd: vault.dir,
          session_id: "sess-update",
        },
      },
      {
        label: "Antigravity wrapped PostComment",
        raw: {
          hookEventName: "PreToolUse",
          conversationId: "sess-comment",
          workspacePaths: [vault.dir],
          cwd: vault.dir,
          toolCall: {
            id: "tc-comment",
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: "PostComment",
              Arguments: { issueId: "WOS-189", body: "Proposed fix" },
            },
          },
        },
      },
      {
        label: "Antigravity wrapped BulkUpdateIssue",
        raw: {
          hookEventName: "PreToolUse",
          conversationId: "sess-bulk",
          workspacePaths: [vault.dir],
          cwd: vault.dir,
          toolCall: {
            id: "tc-bulk",
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: "BulkUpdateIssue",
              Arguments: { ids: ["WOS-189", "WOS-174"] },
            },
          },
        },
      },
      {
        label: "Antigravity wrapped CreateIssue",
        raw: {
          hookEventName: "PreToolUse",
          conversationId: "sess-create",
          workspacePaths: [vault.dir],
          cwd: vault.dir,
          toolCall: {
            id: "tc-create",
            name: "call_mcp_tool",
            args: {
              ServerName: "linear_linear",
              ToolName: "CreateIssue",
              Arguments: { team: "WizOS", title: "[Triage] Bug" },
            },
          },
        },
      },
    ] as const;

    for (const testCase of cases) {
      const ledger = new SessionGuardrailLedger();
      const normalized = normalizeExternalPreToolPayload(testCase.raw, { workspacePath: vault.dir });
      assert.ok(normalized !== null, `${testCase.label} must normalize`);

      // Read-only tracker calls NEVER block and never consume the once-per-session gate (`D008`).
      for (const readTool of ["ListIssues", "RetrieveEntities", "ListProjects", "ListTeams"]) {
        const readCall = normalizeExternalPreToolPayload(
          {
            hookEventName: "PreToolUse",
            conversationId: normalized.sessionId,
            workspacePaths: [vault.dir],
            cwd: vault.dir,
            toolCall: {
              id: `tc-read-${readTool}`,
              name: "call_mcp_tool",
              args: {
                ServerName: "linear_linear",
                ToolName: readTool,
                Arguments: { team: "WizOS" },
              },
            },
          },
          { workspacePath: vault.dir },
        );
        assert.ok(readCall !== null);
        assert.equal(
          evaluatePreToolGuardrail(readCall, { ledger }).kind,
          "allow",
          `${readTool} must never block (${testCase.label})`,
        );
      }

      // First tracker write/triage mutation denies once naming `wikiwiz_check` + `workspace_path`.
      const first = evaluatePreToolGuardrail(normalized, { ledger });
      assert.equal(first.kind, "deny", `${testCase.label} must deny first`);
      if (first.kind === "deny") {
        assert.equal(first.code, "WIKIWIZ_TWO_HORIZON_READ_REQUIRED");
        assert.match(first.reason, /wikiwiz_check/u);
        assert.ok(
          first.reason.includes(`workspace_path: "${vault.dir}"`),
          `${testCase.label} denial must include workspace_path: ${first.reason}`,
        );
        assert.equal(first.reason.includes("{"), false, "WOS-56: denial prose must avoid JSON braces");
      }

      // After `wikiwiz_check` runs, subsequent tracker mutations pass cleanly.
      ledger.recordCheck(`session:${normalized.sessionId}`, {
        paths: ["packages/runtime/src/guardrail.ts"],
        scopes: ["domain:context-management"],
        workspacePath: vault.dir,
      });
      const second = evaluatePreToolGuardrail(normalized, { ledger });
      assert.equal(second.kind, "allow", `${testCase.label} must allow after wikiwiz_check`);
    }

    // Running `wikiwiz_check` upfront before any tracker triage call avoids any denial altogether.
    const preCheckedLedger = new SessionGuardrailLedger();
    preCheckedLedger.recordCheck("session:pre-checked", {
      paths: ["packages/runtime/src/guardrail.ts"],
      workspacePath: vault.dir,
    });
    const updateCall = normalizeExternalPreToolPayload(
      {
        tool_name: "mcp__linear_linear__UpdateIssue",
        tool_input: { id: "WOS-189", state: "In Progress" },
        cwd: vault.dir,
        session_id: "pre-checked",
      },
      { workspacePath: vault.dir },
    );
    assert.ok(updateCall !== null);
    assert.equal(evaluatePreToolGuardrail(updateCall, { ledger: preCheckedLedger }).kind, "allow");
  });

  it("gates tracker triage mutations on external vaults with active guardrails (no D009 node IDs) and respects knowledge-only", (t) => {
    const guardedVault = seedVault(t, {
      workspaceId: "ext-guarded-vault",
      nodes: [
        {
          id: "landmine-auth-token",
          title: "Auth token expiry landmine",
          type: "landmine",
          scopes: ["path:src/auth/**"],
        },
      ],
    });
    const ledger = new SessionGuardrailLedger();
    const commentCall = normalizeExternalPreToolPayload(
      {
        tool_name: "mcp__github__add_issue_comment",
        tool_input: { issue_number: 12, body: "Let's change auth token TTL" },
        cwd: guardedVault.dir,
        session_id: "ext-sess-1",
      },
      { workspacePath: guardedVault.dir },
    );
    assert.ok(commentCall !== null);
    const denied = evaluatePreToolGuardrail(commentCall, { ledger });
    assert.equal(denied.kind, "deny");
    if (denied.kind === "deny") {
      assert.match(denied.reason, /wikiwiz_check/u);
      assert.ok(denied.reason.includes(`workspace_path: "${guardedVault.dir}"`));
    }
    assert.equal(evaluatePreToolGuardrail(commentCall, { ledger }).kind, "allow");
  });
});

describe("WOS-189 — SessionStart Turn-1 Tripwire Map workspace_path & <= 250-token ceiling", () => {
  it("surfaces resolved workspace_path and stays <= 250 tokens at both 20 docs and 2,000 docs", () => {
    const longManagedPath =
      "/Users/dev/.wikiwiz/vaults/enterprise-monorepo-workspace-1234abcd";

    const small20 = formatStaticTurn1TripwireMap({
      workspaceId: "small-20",
      workspaceName: "Small Vault",
      workspacePath: longManagedPath,
      scopeCounts: [
        { scope: "packages/runtime/**", landmineCount: 2, guardrailCount: 4, totalCount: 6 },
        { scope: "packages/ui/**", landmineCount: 1, guardrailCount: 3, totalCount: 4 },
        { scope: "domain:governance", landmineCount: 0, guardrailCount: 3, totalCount: 3 },
      ],
      totalGuardrailCount: 13,
      totalLandmineCount: 3,
      totalDecisionCount: 7,
      decisionIds: Array.from({ length: 7 }, (_, i) => `D${String(i + 1).padStart(3, "0")}-rule`),
      landmineIds: ["landmine-a", "landmine-b", "landmine-c"],
    });
    assert.ok(
      small20.text.includes(`workspace_path: "${longManagedPath}"`),
      `20-doc map must include workspace_path: ${small20.text}`,
    );
    assert.ok(
      small20.tokensUsed <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
      `20-doc map used ${small20.tokensUsed} tokens (> ${WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS})`,
    );
    assert.equal(small20.tokensUsed, estimateUtf8Tokens(small20.text));
    assert.equal(small20.text.includes("{"), false);

    const large2000 = formatStaticTurn1TripwireMap({
      workspaceId: "enterprise-2000",
      workspaceName: "Enterprise 2000-Doc Monorepo",
      workspacePath: longManagedPath,
      scopeCounts: Array.from({ length: 80 }, (_, i) => ({
        scope: i % 2 === 0 ? `packages/pkg-${i}/**` : `domain:subsystem-${i}`,
        landmineCount: 5,
        guardrailCount: 20,
        totalCount: 25,
      })),
      totalGuardrailCount: 2000,
      totalLandmineCount: 400,
      totalDecisionCount: 120,
      decisionIds: Array.from({ length: 120 }, (_, i) => `D${String(i + 1).padStart(3, "0")}-rule`),
      landmineIds: Array.from({ length: 40 }, (_, i) => `landmine-rule-${i}`),
    });
    assert.ok(
      large2000.text.includes(`workspace_path: "${longManagedPath}"`),
      `2,000-doc map must include workspace_path: ${large2000.text}`,
    );
    assert.ok(
      large2000.tokensUsed <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
      `2,000-doc map used ${large2000.tokensUsed} tokens (> ${WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS})`,
    );
    assert.equal(large2000.text.includes("{"), false);
  });

  it("includes resolved workspace_path in evaluateSessionStartTripwire for both in-repo and managed-separate vaults", (t: TestContext) => {
    // 1. In-repo vault
    const inRepo = seedVault(t, {
      workspaceId: "in-repo-ws",
      name: "In-Repo Vault",
      nodes: [
        {
          id: "landmine-in-repo",
          title: "In-repo landmine",
          type: "landmine",
          scopes: ["path:src/**"],
        },
      ],
    });
    const inRepoDecision = evaluateSessionStartTripwire({ cwd: inRepo.dir });
    assert.equal(inRepoDecision.kind, "inject");
    assert.ok(inRepoDecision.tokensUsed <= SESSION_START_TRIPWIRE_MAX_TOKENS);
    assert.ok(
      inRepoDecision.tripwireMarkdown.includes(`workspace_path: "${inRepoDecision.workspacePath}"`),
      `in-repo SessionStart must include resolved workspace_path: ${inRepoDecision.tripwireMarkdown}`,
    );

    // 2. Managed-separate vault
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos189-managed-")));
    const homeDir = path.join(root, "home");
    const wikiwizHome = path.join(homeDir, ".wikiwiz");
    const codeRepo = path.join(root, "code-repo");
    fs.mkdirSync(wikiwizHome, { recursive: true });
    fs.mkdirSync(codeRepo, { recursive: true });

    const prevHome = process.env["HOME"];
    const prevWikiWizHome = process.env["WIKIWIZ_HOME"];
    process.env["HOME"] = homeDir;
    process.env["WIKIWIZ_HOME"] = wikiwizHome;
    t.after(() => {
      if (prevHome === undefined) {
        delete process.env["HOME"];
      } else {
        process.env["HOME"] = prevHome;
      }
      if (prevWikiWizHome === undefined) {
        delete process.env["WIKIWIZ_HOME"];
      } else {
        process.env["WIKIWIZ_HOME"] = prevWikiWizHome;
      }
      fs.rmSync(root, { recursive: true, force: true });
    });

    fs.writeFileSync(path.join(codeRepo, "index.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["init", "-q", "-b", "main", codeRepo], { encoding: "utf8" });
    execFileSync("git", ["-C", codeRepo, "add", "-A"], { encoding: "utf8" });
    execFileSync(
      "git",
      [
        "-C",
        codeRepo,
        "-c",
        "user.name=WOS-189",
        "-c",
        "user.email=wos189@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "seed",
      ],
      { encoding: "utf8" },
    );

    const canonical = resolveCanonicalProjectRoot(codeRepo);
    const managedVault = deriveManagedVaultPath(
      canonical.projectRoot,
      "managed-wos189",
      canonical.canonicalProjectKey,
      { homeDir: wikiwizHome },
    );
    fs.mkdirSync(path.join(managedVault, ".wikiwiz"), { recursive: true });
    fs.mkdirSync(path.join(managedVault, "wiki", "landmine"), { recursive: true });
    fs.writeFileSync(
      path.join(managedVault, ".wikiwiz", "config.yaml"),
      [
        "schema_version: 0.1.0",
        "workspace:",
        "  id: managed-wos189",
        "  name: Managed WOS-189",
        "  role: product-workspace",
        "  nodes_dir: wiki",
        "storage:",
        "  mode: managed-separate",
        "  canonical_ref: refs/heads/main",
        "  derived_index: .wikiwiz/index.sqlite",
        "  staging_store: .wikiwiz/staging.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "ontology:",
        "  packs:",
        "    - wizos-core-v1",
        "model_tiers:",
        "  frontier:",
        '    posture: "Architecture"',
        "  economy:",
        '    posture: "Execution"',
        "",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(managedVault, "wiki", "landmine", "landmine-managed.md"),
      [
        "---",
        "id: landmine-managed",
        "type: landmine",
        "status: active-truth",
        "owners: [john]",
        "scopes:",
        "  - path:src/**",
        "---",
        "",
        "# Managed landmine",
        "",
        "Body prose.",
        "",
      ].join("\n"),
      "utf8",
    );
    execFileSync("git", ["init", "-q", "-b", "main", managedVault], { encoding: "utf8" });
    execFileSync("git", ["-C", managedVault, "add", "-A"], { encoding: "utf8" });
    execFileSync(
      "git",
      [
        "-C",
        managedVault,
        "-c",
        "user.name=WOS-189",
        "-c",
        "user.email=wos189@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "seed managed",
      ],
      { encoding: "utf8" },
    );
    writeStorageBindings(
      {
        version: 1,
        bindings: [
          {
            canonicalProjectKey: canonical.canonicalProjectKey,
            projectRoot: canonical.projectRoot,
            workspaceId: "managed-wos189",
            workspaceName: "Managed WOS-189",
            isGitRepo: true,
            mode: "managed-separate",
            managedVaultPath: managedVault,
            updatedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
      },
      { homeDir: wikiwizHome },
    );

    const managedDecision = evaluateSessionStartTripwire({ cwd: codeRepo });
    assert.equal(managedDecision.kind, "inject");
    assert.equal(managedDecision.workspacePath, managedVault);
    assert.ok(managedDecision.tokensUsed <= SESSION_START_TRIPWIRE_MAX_TOKENS);
    assert.ok(
      managedDecision.tripwireMarkdown.includes(`workspace_path: "${managedVault}"`),
      `managed-separate SessionStart must surface resolved managed vault workspace_path: ${managedDecision.tripwireMarkdown}`,
    );
  });
});

describe("WOS-189 — locked WOS-174 per-worktree commit-gate scoping seam", () => {
  it("isolates pending governed edits per linked worktree while keeping primary checkout unscoped", (t) => {
    const vault = seedVault(t, {
      workspaceId: "wos174-seam",
      nodes: [
        {
          id: "landmine-seam-src",
          title: "Guarded src",
          type: "landmine",
          scopes: ["path:src/**"],
        },
      ],
    });

    const primaryScope = resolveWorktreeCommitGateScope({ workspacePath: vault.dir });
    assert.equal(primaryScope.worktreeKey, PRIMARY_WORKTREE_KEY);
    assert.equal(formatScopedPendingEditKey("src/a.ts", primaryScope), "src/a.ts");

    const wtAScope = resolveWorktreeCommitGateScope({
      workspacePath: vault.dir,
      worktreeRoot: path.join(vault.dir, ".worktrees", "wos-a"),
      sessionId: "sess-a",
    });
    const wtBScope = resolveWorktreeCommitGateScope({
      workspacePath: vault.dir,
      worktreeRoot: path.join(vault.dir, ".worktrees", "wos-b"),
      sessionId: "sess-b",
    });
    assert.notEqual(wtAScope.worktreeKey, PRIMARY_WORKTREE_KEY);
    assert.notEqual(wtAScope.worktreeKey, wtBScope.worktreeKey);

    const scopedKeyA = formatScopedPendingEditKey("src/a.ts", wtAScope);
    assert.equal(scopedKeyA, `wt:${wtAScope.worktreeKey}::src/a.ts`);
    assert.deepEqual(parseScopedPendingEditKey(scopedKeyA), {
      worktreeKey: wtAScope.worktreeKey,
      relativePath: "src/a.ts",
    });
    assert.equal(pendingEditMatchesWorktreeScope(scopedKeyA, wtAScope), true);
    assert.equal(pendingEditMatchesWorktreeScope(scopedKeyA, wtBScope), false);
    assert.equal(pendingEditMatchesWorktreeScope(scopedKeyA, primaryScope), false);
    assert.equal(pathIsCoveredByCheckEntry(scopedKeyA, "src/a.ts"), true);
    assert.equal(pathIsCoveredByCheckEntry(scopedKeyA, `wt:${wtBScope.worktreeKey}::src/a.ts`), false);

    // End-to-end runtime evaluation: Worktree A edit blocks commit in A, allows commit in B.
    const ledger = new SessionGuardrailLedger();
    const index = new WorkspaceGuardrailIndex({
      openRuntime: (wp) => openWorkspaceRuntime({ workspacePath: wp, mode: "worktree" }),
    });
    ledger.recordCheck("session:shared", { paths: ["src/a.ts"], workspacePath: vault.dir });

    const editInA = evaluatePreToolGuardrail(
      {
        harness: "antigravity",
        sessionId: "shared",
        toolName: "edit_file",
        category: "file-mutation",
        workspacePath: vault.dir,
        targetPaths: [path.join(vault.dir, "src/a.ts")],
        gitAction: null,
        arguments: { Path: "src/a.ts" },
      },
      { ledger, index, worktreeScope: wtAScope },
    );
    assert.equal(editInA.kind, "allow");

    const commitCall = {
      harness: "antigravity" as const,
      sessionId: "shared",
      toolName: "run_command",
      category: "shell-command" as const,
      workspacePath: vault.dir,
      targetPaths: [] as readonly string[],
      command: "git commit -m 'test'",
      gitAction: "git commit" as const,
      arguments: { CommandLine: "git commit -m 'test'" },
    };

    const commitInB = evaluatePreToolGuardrail(commitCall, {
      ledger,
      index,
      worktreeScope: wtBScope,
    });
    assert.equal(commitInB.kind, "allow", "Worktree A pending edit must NOT block sibling Worktree B");

    const commitInA = evaluatePreToolGuardrail(commitCall, {
      ledger,
      index,
      worktreeScope: wtAScope,
    });
    assert.equal(commitInA.kind, "deny", "Worktree A pending edit must still block Worktree A commit");
    if (commitInA.kind === "deny") {
      assert.equal(commitInA.code, "WIKIWIZ_POST_EDIT_CHECK_REQUIRED");
      assert.deepEqual(commitInA.uncheckedPaths, ["src/a.ts"]);
      assert.equal(commitInA.reason.includes("wt:"), false, "denial prose must display clean relative path");
    }

    // Post-edit `wikiwiz_check` clears Worktree A cleanly.
    ledger.recordCheck("session:shared", {
      paths: ["src/a.ts"],
      workspacePath: vault.dir,
      worktreeScope: wtAScope,
    });
    assert.equal(
      evaluatePreToolGuardrail(commitCall, { ledger, index, worktreeScope: wtAScope }).kind,
      "allow",
    );
  });

  it("includes killed-approach, active-truth spec, and invariant-bearing areas in Tripwire Guarded areas while excluding exploratory/retired nodes", (t: TestContext) => {
    const vault = seedVault(t, {
      workspaceId: "tripwire-killed-spec",
      name: "Tripwire Killed & Spec Coverage",
      nodes: [
        {
          id: "killed-legacy-split-ui",
          title: "Killed Approach: Legacy Split UI",
          type: "killed-approach",
          status: "active-truth",
          scopes: ["path:src/ui/**", "domain:ui"],
          body: "Never revive src/ui/LegacySplit.ts.",
        },
        {
          id: "spec-billing-contract",
          title: "Spec: Billing Contract",
          type: "spec",
          status: "active-truth",
          scopes: ["path:src/billing/**"],
          body: "Use integer microcents.",
        },
        {
          id: "arch-with-invariants",
          title: "Architecture: Sync Boundary",
          type: "architecture",
          status: "active-truth",
          scopes: ["path:src/sync/**"],
          invariants: { single_writer: true },
          body: "Single writer owns the log.",
        },
        {
          id: "note-exploratory-utils",
          title: "Exploratory Utils Note",
          type: "note",
          status: "exploratory",
          scopes: ["path:src/utils/**"],
          body: "Scratch note that must not guard src/utils.",
        },
        {
          id: "killed-retired-old",
          title: "Archived Killed Approach",
          type: "killed-approach",
          status: "archived",
          scopes: ["path:src/archived/**"],
          body: "Retired guidance.",
        },
      ],
    });
    const rt = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "git-ref" });
    t.after(() => rt.close());

    const catalog = buildWikiWizTripwireCatalog(rt.prepare().snapshot);
    assert.equal(catalog.totalGuardrailCount, 3);
    assert.equal(catalog.totalLandmineCount, 0);
    assert.equal(catalog.totalDecisionCount, 0);
    const scopes = catalog.scopeCounts.map((entry) => entry.scope);
    assert.ok(scopes.includes("src/ui/**"), `expected src/ui/** in ${scopes.join(", ")}`);
    assert.ok(scopes.includes("src/billing/**"), `expected src/billing/** in ${scopes.join(", ")}`);
    assert.ok(scopes.includes("src/sync/**"), `expected src/sync/** in ${scopes.join(", ")}`);
    assert.equal(scopes.includes("src/utils/**"), false, "exploratory note must not mark src/utils/** guarded");
    assert.equal(scopes.includes("src/archived/**"), false, "archived node must not mark src/archived/** guarded");

    const rendered = formatStaticTurn1TripwireMap(catalog);
    assert.ok(rendered.text.includes("src/ui/**"), `rendered map missing src/ui/**: ${rendered.text}`);
    assert.ok(rendered.text.includes("src/billing/**"), `rendered map missing src/billing/**: ${rendered.text}`);
    assert.ok(rendered.text.includes("src/sync/**"), `rendered map missing src/sync/**: ${rendered.text}`);
    assert.equal(rendered.text.includes("src/utils/**"), false);
  });
});
