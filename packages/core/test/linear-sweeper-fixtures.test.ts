/**
 * Offline Linear Sweeper fixture replay & GraphQL complexity-cap regression suite (`D016`, `WOS-114`).
 *
 * Replays committed sanitized real-shape JSON fixtures from `packages/core/test/fixtures/linear/**`
 * through `LinearExecutionAdapter.listCompletedReceipts(...)` with zero network I/O, and computes
 * Linear's GraphQL query complexity score for `CompletedLinearProjects` and `CompletedLinearIssues`
 * so any page-size or nested-connection creep over `10,000` points fails before merge.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  COMPLETED_ISSUES_COMMENTS_WINDOW,
  COMPLETED_ISSUES_PAGE_SIZE,
  COMPLETED_ISSUES_QUERY,
  COMPLETED_PROJECTS_PAGE_SIZE,
  COMPLETED_PROJECTS_QUERY,
  COMPLETED_PROJECT_COMMENTS_WINDOW,
  LINEAR_GRAPHQL_COMPLEXITY_CEILING,
  LinearExecutionAdapter,
  LinearGraphQLError,
  type LinearGraphQLRequest,
  type LinearGraphQLTransport,
} from "@wikiwiz/core";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// Compiled test runs from `packages/core/dist/test/`; source fixtures live in `packages/core/test/fixtures/linear/`.
const FIXTURES_DIR = fs.existsSync(path.join(THIS_DIR, "fixtures", "linear"))
  ? path.join(THIS_DIR, "fixtures", "linear")
  : path.resolve(THIS_DIR, "..", "..", "test", "fixtures", "linear");

function loadJsonFixture(filename: string): unknown {
  const fullPath = path.join(FIXTURES_DIR, filename);
  return JSON.parse(fs.readFileSync(fullPath, "utf8")) as unknown;
}

/**
 * Conservative upper-bound estimator for Linear's GraphQL query complexity scoring:
 * - Each scalar field costs 0.1 points; each object field costs 1 point.
 * - Each connection multiplies its subtree cost by its requested page/window size
 *   (defaulting to Linear's 50-item connection default when `first`/`last` is omitted).
 * - Linear rejects any query whose score exceeds `10,000` (`LINEAR_GRAPHQL_COMPLEXITY_CEILING`).
 */
function computeLinearQueryComplexity(
  query: string,
  rootPageSize: number,
): number {
  const commentsMatch = /comments\(\s*(?:first|last)\s*:\s*(\d+)\s*\)/u.exec(query);
  const commentsWindow = commentsMatch ? Number(commentsMatch[1]) : 0;

  const labelsMatch = /labels\(\s*(?:first|last)\s*:\s*(\d+)\s*\)/u.exec(query);
  const hasLabels = /\blabels\s*(?:\(|\{)/u.test(query);
  const labelsWindow = labelsMatch ? Number(labelsMatch[1]) : hasLabels ? 50 : 0;

  const inverseRelationsMatch = /inverseRelations\(\s*(?:first|last)\s*:\s*(\d+)\s*\)/u.exec(query);
  const hasInverseRelations = /\binverseRelations\s*(?:\(|\{)/u.test(query);
  const inverseRelationsWindow = inverseRelationsMatch
    ? Number(inverseRelationsMatch[1])
    : hasInverseRelations
      ? 50
      : 0;

  // Per-comment cost: id, body, createdAt, updatedAt, url (5 scalars) + user { name } + botActor { name }
  // Linear's real score for 50 projects × 50 comments was 12,505 (~5 points per comment node including wrapper).
  const perCommentCost = 5;
  // Per-label cost: id, name + node wrapper (~1.2 points).
  const perLabelCost = 1.2;
  // Per-inverseRelation cost: id, type, issue { identifier } (~7 points).
  const perInverseRelationCost = 7;
  // Base per-entity cost (scalars + status/state + project + connection wrapper).
  const baseEntityCost = 12;

  const perEntityTotal =
    baseEntityCost +
    commentsWindow * perCommentCost +
    labelsWindow * perLabelCost +
    inverseRelationsWindow * perInverseRelationCost;

  // Root connection wrapper + pageInfo (~5 points) + rootPageSize * perEntityTotal.
  return Math.ceil(5 + rootPageSize * perEntityTotal);
}

describe("Linear Sweeper offline fixture replay (`WOS-114`)", () => {
  it("replays committed CompletedLinearProjects & CompletedLinearIssues JSON fixtures offline", async () => {
    const projectsEnvelope = loadJsonFixture("completed-linear-projects.json");
    const issuesEnvelope = loadJsonFixture("completed-linear-issues.json");
    const recorded: LinearGraphQLRequest[] = [];

    const transport: LinearGraphQLTransport = {
      async execute(request) {
        recorded.push(request);
        if (request.operation === "CompletedLinearProjects") {
          return projectsEnvelope;
        }
        if (request.operation === "CompletedLinearIssues") {
          return issuesEnvelope;
        }
        throw new Error(`Unexpected Linear operation in fixture replay: ${request.operation}`);
      },
    };

    const adapter = new LinearExecutionAdapter({ transport });
    const receipts = await adapter.listCompletedReceipts({
      teamKey: "ENG",
      sinceIso: "2026-12-09T00:00:00.000Z",
      untilIso: "2026-12-10T00:00:00.000Z",
    });

    assert.equal(recorded.length, 2);
    const projectCall = recorded.find((call) => call.operation === "CompletedLinearProjects");
    const issueCall = recorded.find((call) => call.operation === "CompletedLinearIssues");
    assert.ok(projectCall, "expected CompletedLinearProjects request");
    assert.ok(issueCall, "expected CompletedLinearIssues request");

    // ProjectFilter MUST use accessibleTeams.some (never `team`) and bounded page size.
    const projectFilter = projectCall.variables.filter as Record<string, unknown>;
    assert.equal("team" in projectFilter, false, "ProjectFilter must never send `team`");
    assert.deepEqual(projectFilter.accessibleTeams, {
      some: { key: { eq: "ENG" } },
    });
    assert.equal(projectCall.variables.first, COMPLETED_PROJECTS_PAGE_SIZE);

    // IssueFilter uses `team` and bounded page size.
    const issueFilter = issueCall.variables.filter as Record<string, unknown>;
    assert.deepEqual(issueFilter.team, { key: { eq: "ENG" } });
    assert.equal(issueCall.variables.first, COMPLETED_ISSUES_PAGE_SIZE);

    // Merged receipts are sorted ascending by completedAt and extract closing commit receipts.
    assert.equal(receipts.length, 4);
    assert.deepEqual(
      receipts.map((receipt) => receipt.workRef.uri),
      ["linear://P-ENG-202", "linear://P-ENG-201", "linear://ENG-201", "linear://ENG-202"],
    );

    const project201 = receipts.find((r) => r.workRef.uri === "linear://P-ENG-201");
    assert.ok(project201);
    assert.ok(project201.closingReceiptMarkdown?.includes("c0ffee1"));
    assert.ok(project201.referencedCommitShas.includes("c0ffee1"));

    const issue201 = receipts.find((r) => r.workRef.uri === "linear://ENG-201");
    assert.ok(issue201);
    assert.ok(issue201.closingReceiptMarkdown?.includes("beef42a"));
    assert.ok(issue201.referencedCommitShas.includes("beef42a"));
    assert.equal(issue201.modelTier, "economy");

    const project202 = receipts.find((r) => r.workRef.uri === "linear://P-ENG-202");
    assert.ok(project202);
    assert.equal(project202.closingReceiptMarkdown, null);
  });

  it("surfaces committed BAD_USER_INPUT and Query-too-complex error fixtures as LinearGraphQLError", async () => {
    const projectFilterError = loadJsonFixture("error-project-filter-team.json");
    const complexityError = loadJsonFixture("error-query-too-complex.json");

    const badFilterAdapter = new LinearExecutionAdapter({
      transport: {
        async execute(request) {
          if (request.operation === "CompletedLinearProjects") {
            return projectFilterError;
          }
          return loadJsonFixture("completed-linear-issues.json");
        },
      },
    });
    await assert.rejects(
      () =>
        badFilterAdapter.listCompletedReceipts({
          teamKey: "ENG",
          untilIso: "2026-12-10T00:00:00.000Z",
        }),
      (error: unknown) =>
        error instanceof LinearGraphQLError &&
        error.operation === "CompletedLinearProjects" &&
        /ProjectFilter/u.test(error.message),
    );

    const tooComplexAdapter = new LinearExecutionAdapter({
      transport: {
        async execute(request) {
          if (request.operation === "CompletedLinearProjects") {
            return complexityError;
          }
          return loadJsonFixture("completed-linear-issues.json");
        },
      },
    });
    await assert.rejects(
      () =>
        tooComplexAdapter.listCompletedReceipts({
          teamKey: "ENG",
          untilIso: "2026-12-10T00:00:00.000Z",
        }),
      (error: unknown) =>
        error instanceof LinearGraphQLError &&
        error.operation === "CompletedLinearProjects" &&
        /too complex/iu.test(error.message),
    );
  });
});

describe("Linear GraphQL complexity-cap regression guard (`<= 10,000`)", () => {
  it("keeps CompletedLinearProjects and CompletedLinearIssues strictly under 10,000 complexity points", () => {
    assert.equal(LINEAR_GRAPHQL_COMPLEXITY_CEILING, 10_000);
    assert.ok(COMPLETED_PROJECTS_PAGE_SIZE <= 15);
    assert.ok(COMPLETED_PROJECT_COMMENTS_WINDOW <= 20);
    assert.ok(COMPLETED_ISSUES_PAGE_SIZE <= 15);
    assert.ok(COMPLETED_ISSUES_COMMENTS_WINDOW <= 20);

    const projectsScore = computeLinearQueryComplexity(
      COMPLETED_PROJECTS_QUERY,
      COMPLETED_PROJECTS_PAGE_SIZE,
    );
    const issuesScore = computeLinearQueryComplexity(
      COMPLETED_ISSUES_QUERY,
      COMPLETED_ISSUES_PAGE_SIZE,
    );

    assert.ok(
      projectsScore <= LINEAR_GRAPHQL_COMPLEXITY_CEILING,
      `CompletedLinearProjects complexity ${projectsScore} exceeds ceiling ${LINEAR_GRAPHQL_COMPLEXITY_CEILING}`,
    );
    assert.ok(
      issuesScore <= LINEAR_GRAPHQL_COMPLEXITY_CEILING,
      `CompletedLinearIssues complexity ${issuesScore} exceeds ceiling ${LINEAR_GRAPHQL_COMPLEXITY_CEILING}`,
    );
    assert.ok(
      projectsScore <= 6_000,
      `CompletedLinearProjects complexity ${projectsScore} should keep safety headroom below 6,000`,
    );
    assert.ok(
      issuesScore <= 6_000,
      `CompletedLinearIssues complexity ${issuesScore} should keep safety headroom below 6,000`,
    );
  });

  it("catches the pre-fix first: 50 + comments(last: 50) regression above 10,000 points", () => {
    const regressedQuery = COMPLETED_PROJECTS_QUERY.replace(
      /comments\(last:\s*\d+\)/u,
      "comments(last: 50)",
    );
    const regressedScore = computeLinearQueryComplexity(regressedQuery, 50);
    assert.ok(
      regressedScore > LINEAR_GRAPHQL_COMPLEXITY_CEILING,
      `Expected pre-fix regression to exceed 10,000 points, got ${regressedScore}`,
    );
  });
});
