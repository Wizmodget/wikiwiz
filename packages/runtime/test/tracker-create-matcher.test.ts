/**
 * Tests for built-in and configured tracker issue-creation MCP tool matching (`WOS-188`, `D009`, `D011`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isTrackerIssueCreationCall } from "../src/index.js";

describe("isTrackerIssueCreationCall — built-in tracker MCP matchers (WOS-188)", () => {
  it("matches Linear CreateIssue, create_issue, and save_issue (create-only) across mcp__ and mcp_ naming", () => {
    const createTools = [
      "mcp__linear__CreateIssue",
      "mcp__linear_linear__CreateIssue",
      "mcp__linear-mcp__CreateIssue",
      "mcp__linear__create_issue",
      "mcp__linear_linear__create_issue",
      "mcp_linear_CreateIssue",
      "mcp_linear_linear_CreateIssue",
      "mcp_linear_create_issue",
      "mcp_linear_linear_create_issue",
      "mcp_linear-mcp_CreateIssue",
    ];
    for (const toolName of createTools) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, { team: "WizOS", title: "[Triage] Defect" }),
        true,
        `expected ${toolName} to match as a Linear issue create call`,
      );
    }

    // Stringified JSON arguments are also accepted.
    assert.equal(
      isTrackerIssueCreationCall(
        "mcp__linear_linear__CreateIssue",
        JSON.stringify({ team: "WizOS", title: "[Triage] Stringified" }),
      ),
      true,
    );

    // Linear save_issue preserves create-vs-update semantics (`id` absent/empty = create).
    const saveIssueTools = [
      "mcp__linear__save_issue",
      "mcp__linear_linear__save_issue",
      "mcp_linear_save_issue",
      "mcp_linear_linear_save_issue",
    ];
    for (const toolName of saveIssueTools) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, { team: "WizOS", title: "New" }),
        true,
        `${toolName} without id must match`,
      );
      assert.equal(
        isTrackerIssueCreationCall(toolName, { team: "WizOS", title: "New", id: "" }),
        true,
        `${toolName} with empty id must match`,
      );
      assert.equal(
        isTrackerIssueCreationCall(toolName, { team: "WizOS", title: "New", id: null }),
        true,
        `${toolName} with null id must match`,
      );
      assert.equal(
        isTrackerIssueCreationCall(toolName, { id: "WOS-188", title: "Update" }),
        false,
        `${toolName} with non-empty id must NOT match`,
      );
    }
  });

  it("matches GitHub issue_write (method=create), create_issue, and CreateIssue across mcp__ and mcp_ naming", () => {
    const issueWriteTools = [
      "mcp__github__issue_write",
      "mcp__github-enterprise__issue_write",
      "mcp_github_issue_write",
      "mcp_github-enterprise_issue_write",
    ];
    for (const toolName of issueWriteTools) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, { method: "create", title: "Bug" }),
        true,
        `${toolName} with method=create must match`,
      );
      assert.equal(
        isTrackerIssueCreationCall(toolName, { method: "CREATE", title: "Bug" }),
        true,
        `${toolName} with method=CREATE must match`,
      );
      assert.equal(
        isTrackerIssueCreationCall(toolName, { method: "update", issue_number: 42 }),
        false,
        `${toolName} with method=update must NOT match`,
      );
    }

    const createIssueTools = [
      "mcp__github__create_issue",
      "mcp__github__CreateIssue",
      "mcp__github-enterprise__create_issue",
      "mcp_github_create_issue",
      "mcp_github_CreateIssue",
      "mcp_github-enterprise_create_issue",
    ];
    for (const toolName of createIssueTools) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, { owner: "Wizmodget", repo: "wikiwiz", title: "Bug" }),
        true,
        `expected ${toolName} to match as a GitHub issue create call`,
      );
    }
  });

  it("matches Jira / Atlassian create_issue, CreateIssue, createJiraIssue, and create_jira_issue", () => {
    const jiraTools = [
      "mcp__jira__create_issue",
      "mcp__jira__CreateIssue",
      "mcp__jira__createJiraIssue",
      "mcp__jira__create_jira_issue",
      "mcp__atlassian__create_issue",
      "mcp__atlassian__CreateIssue",
      "mcp__atlassian__createJiraIssue",
      "mcp__atlassian-mcp__createJiraIssue",
      "mcp_jira_create_issue",
      "mcp_jira_createJiraIssue",
      "mcp_atlassian_create_issue",
      "mcp_atlassian_createJiraIssue",
    ];
    for (const toolName of jiraTools) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, { project: "ENG", summary: "New task" }),
        true,
        `expected ${toolName} to match as a Jira/Atlassian issue create call`,
      );
    }
  });

  it("never matches read-only, update, comment, or unrelated tools (pre_execute_unguarded_zero_friction)", () => {
    const nonCreateTools = [
      "mcp__linear__ListIssues",
      "mcp__linear_linear__ListIssues",
      "mcp_linear_linear_ListIssues",
      "mcp__linear__RetrieveEntities",
      "mcp__linear_linear__RetrieveEntities",
      "mcp__linear__get_issue",
      "mcp__linear__search_issues",
      "mcp__linear__list_issues",
      "mcp__linear_linear__UpdateIssue",
      "mcp_linear_linear_UpdateIssue",
      "mcp__linear_linear__PostComment",
      "mcp_linear_linear_PostComment",
      "mcp__linear__create_comment",
      "mcp__github__list_issues",
      "mcp__github__get_issue",
      "mcp__github__search_issues",
      "mcp__github__update_issue",
      "mcp__jira__search_issues",
      "mcp__atlassian__getJiraIssue",
      "mcp__other__CreateIssue",
      "mcp__other__create_issue",
      "mcp__wikiwiz__wikiwiz_search",
      "edit",
      "write",
    ];
    for (const toolName of nonCreateTools) {
      assert.equal(
        isTrackerIssueCreationCall(toolName, { title: "Should not trigger" }),
        false,
        `expected ${toolName} NOT to match`,
      );
    }

    // Unparseable / null arguments fail open.
    assert.equal(isTrackerIssueCreationCall("mcp__linear_linear__CreateIssue", null), false);
    assert.equal(isTrackerIssueCreationCall("mcp__linear_linear__CreateIssue", "{bad-json"), false);
  });

  it("respects knowledge-only opt-out and custom planning.mcpCreateTools overrides", () => {
    assert.equal(
      isTrackerIssueCreationCall(
        "mcp__linear_linear__CreateIssue",
        { team: "WizOS", title: "Skipped" },
        { mode: "knowledge-only" },
      ),
      false,
    );
    assert.equal(
      isTrackerIssueCreationCall(
        "mcp__atlassian__createJiraIssue",
        { project: "ENG", summary: "Skipped" },
        { mode: "knowledge-only" },
      ),
      false,
    );

    const customPlanning = {
      mode: "external-tracker" as const,
      mcpCreateTools: ["mcp__custom_tracker__new_ticket", "mcp__linear_linear__CreateIssue"],
    };
    assert.equal(
      isTrackerIssueCreationCall("mcp__custom_tracker__new_ticket", { title: "Custom" }, customPlanning),
      true,
    );
    assert.equal(
      isTrackerIssueCreationCall("mcp__linear_linear__CreateIssue", { title: "Allowed" }, customPlanning),
      true,
    );
    // Built-in matchers outside the custom allowlist do not trigger when mcpCreateTools is set.
    assert.equal(
      isTrackerIssueCreationCall("mcp__github__create_issue", { title: "Not listed" }, customPlanning),
      false,
    );
  });
});
