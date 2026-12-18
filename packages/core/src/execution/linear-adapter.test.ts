/**
 * Offline unit tests for `LinearExecutionAdapter` (`linear://` V1) — `WOS-17`.
 *
 * Dogfoods the locked Cut 3 fixtures (`CUT3_COMPLETED_RECEIPT_FIXTURE`,
 * `CUT3_ESCALATION_RECEIPT_FIXTURE`, `CUT3_QUARANTINED_FINDING_FIXTURE`) from
 * `packages/core/src/contracts/fixtures.ts` against the injected-transport seam so the suite
 * runs 100% offline inside `./Scripts/verify.sh`.
 *
 * Governing context: `wiki/architecture/arch-federated-context-and-execution-seam.md` §3,
 * `wiki/specs/spec-context-compiler-and-metabolism.md` §2, `AGENTS.md` §3 Rule 4 / §6.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  CUT3_COMPLETED_RECEIPT_FIXTURE,
  CUT3_ESCALATION_RECEIPT_FIXTURE,
  CUT3_QUARANTINED_FINDING_FIXTURE,
} from "../contracts/fixtures.js";
import type { QuarantinedFindingSubmission } from "../contracts/execution.js";
import {
  LinearExecutionAdapter,
  buildQuarantinedFindingDescription,
  COMPLETED_ISSUES_COMMENTS_WINDOW,
  COMPLETED_ISSUES_PAGE_SIZE,
  COMPLETED_PROJECT_COMMENTS_WINDOW,
  COMPLETED_PROJECTS_PAGE_SIZE,
  createLinearExecutionAdapter,
  extractBranchNames,
  extractCommitShas,
  isEscalationComment,
  selectClosingReceiptComment,
} from "./linear-adapter.js";
import { LinearGraphQLError } from "./linear-graphql-client.js";
import type {
  LinearGraphQLRequest,
  LinearGraphQLTransport,
} from "./linear-graphql-client.js";
import {
  COMPLETED_ISSUES_RESPONSE,
  COMPLETED_ISSUES_REQUEST,
  COMPLETED_PROJECTS_RESPONSE,
  COMPLETED_PROJECTS_REQUEST,
  FIXTURE_TEAM_KEY,
  FIXTURE_WINDOW,
  PROJECT_FILTER_TEAM_ERROR_RESPONSE,
  PROJECT_FILTER_TEAM_HTTP_400_BODY,
  QUERY_TOO_COMPLEX_ERROR_RESPONSE,
} from "./__fixtures__/linear-graphql.fixtures.js";
import {
  createRecordingFetch,
  createScriptedLinearTransport,
  findCall,
  operationMatches,
  respondWith,
} from "./test-helpers.js";

interface RecordedCall {
  readonly operation: string;
  readonly variables: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
}

type Handler = (request: LinearGraphQLRequest) => unknown;

function harness(handler: Handler): {
  readonly adapter: LinearExecutionAdapter;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const transport: LinearGraphQLTransport = {
    async execute(request, options) {
      calls.push({
        operation: request.operation,
        variables: { ...request.variables },
        signal: options?.signal,
      });
      return handler(request);
    },
  };
  return { adapter: new LinearExecutionAdapter({ transport }), calls };
}

function data(connectionKey: string, nodes: readonly unknown[], hasNextPage = false, endCursor: string | null = null): unknown {
  return {
    data: {
      [connectionKey]: { nodes, pageInfo: { hasNextPage, endCursor } },
    },
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Fixture-derived raw Linear nodes                                                              */
/* -------------------------------------------------------------------------------------------- */

function completedIssueNode(): Record<string, unknown> {
  const fixture = CUT3_COMPLETED_RECEIPT_FIXTURE;
  return {
    id: "uuid-wos-12",
    identifier: fixture.workRef.externalId,
    title: fixture.title,
    description: fixture.summaryMarkdown,
    url: fixture.url,
    updatedAt: fixture.updatedAt,
    completedAt: fixture.completedAt,
    state: { id: "state-done", name: "Done", type: "completed" },
    labels: {
      nodes: fixture.labels.map((name, index) => ({ id: `label-${String(index)}`, name })),
    },
    project: { id: "uuid-p-wos-15", identifier: "P-WOS-15", name: "Cut 3" },
    inverseRelations: { nodes: [] },
    comments: {
      nodes: [
        {
          id: "comment-progress",
          body: "Started implementation.",
          createdAt: "2026-11-27T14:00:00.000Z",
          updatedAt: "2026-11-27T14:00:00.000Z",
          url: null,
          author: { name: "Economy Worker" },
        },
        {
          id: "comment-closing",
          body: fixture.closingReceiptMarkdown,
          createdAt: "2026-11-27T15:12:56.832Z",
          updatedAt: "2026-11-27T15:12:56.832Z",
          url: null,
          author: { name: "Economy Worker" },
        },
      ],
    },
  };
}

function escalationCommentNode(): Record<string, unknown> {
  const fixture = CUT3_ESCALATION_RECEIPT_FIXTURE;
  return {
    id: fixture.commentId,
    body: fixture.escalationMarkdown,
    createdAt: fixture.createdAt,
    updatedAt: fixture.updatedAt,
    url: null,
    author: { name: fixture.author },
    issue: {
      id: "uuid-wos-18",
      identifier: fixture.workRef.externalId,
      title: fixture.issueTitle,
      url: "https://linear.app/wizmodget/issue/WOS-18",
      state: { id: "state-done", name: "Done", type: "completed" },
    },
  };
}

/* -------------------------------------------------------------------------------------------- */
/* parseWorkRef                                                                                 */
/* -------------------------------------------------------------------------------------------- */

test("parseWorkRef canonicalizes issues and projects and rejects foreign schemes", () => {
  const { adapter } = harness(() => ({ data: {} }));
  assert.equal(adapter.scheme, "linear");
  assert.deepEqual(adapter.parseWorkRef("linear://wos-12"), {
    uri: "linear://WOS-12",
    scheme: "linear",
    externalId: "WOS-12",
    entityKind: "issue",
    teamKey: "WOS",
    number: 12,
  });
  assert.equal(adapter.parseWorkRef("linear://P-WOS-17")?.entityKind, "project");
  assert.equal(adapter.parseWorkRef("wizwork://W-1"), null);
  assert.equal(adapter.parseWorkRef("linear://WOS-0"), null);
  assert.equal(adapter.parseWorkRef("https://linear.app/x"), null);
  assert.equal(adapter.parseWorkRef("  linear://WOS-7  ")?.number, 7);
});

/* -------------------------------------------------------------------------------------------- */
/* resolveWorkRefs                                                                              */
/* -------------------------------------------------------------------------------------------- */

test("resolveWorkRefs batch-resolves issues and projects into locked records", async () => {
  const { adapter, calls } = harness((request) => {
    if (request.operation === "ResolveLinearIssues") {
      return data("issues", [
        {
          id: "uuid-wos-12",
          identifier: "WOS-12",
          title: "Implement CLI",
          description: "desc",
          url: "https://linear.app/wizmodget/issue/WOS-12",
          updatedAt: "2026-11-27T15:12:56.855Z",
          completedAt: "2026-11-27T15:12:56.832Z",
          state: { id: "s-done", name: "Done", type: "completed" },
          labels: { nodes: [{ id: "l1", name: "tier:economy" }, { id: "l2", name: "engine" }] },
          project: { id: "p1", identifier: "P-WOS-15", name: "Cut 3" },
          inverseRelations: {
            nodes: [
              { id: "r1", type: "blocks", issue: { identifier: "WOS-10" } },
              { id: "r2", type: "related", issue: { identifier: "WOS-11" } },
              { id: "r3", type: "blocks", issue: { identifier: "wos-10" } },
            ],
          },
        },
      ]);
    }
    return data("projects", [
      {
        id: "uuid-p-wos-15",
        identifier: "P-WOS-15",
        name: "Cut 3",
        description: "Cut-line project",
        url: "https://linear.app/wizmodget/project/P-WOS-15",
        updatedAt: "2026-11-27T16:00:00.000Z",
        completedAt: null,
        state: { id: "ps-started", name: "In Progress", type: "started" },
        labels: { nodes: [{ id: "l3", name: "tier:frontier" }] },
      },
    ]);
  });

  const resolved = await adapter.resolveWorkRefs([
    "linear://WOS-12",
    "linear://P-WOS-15",
    "wizwork://W-1",
    "not-a-uri",
    "linear://WOS-12",
  ]);

  assert.deepEqual(calls.map((call) => call.operation), [
    "ResolveLinearIssues",
    "ResolveLinearProjects",
  ]);
  assert.equal(resolved.size, 2);
  const issue = resolved.get("linear://WOS-12");
  assert.ok(issue);
  assert.equal(issue.entityKind, "issue");
  assert.equal(issue.teamKey, "WOS");
  assert.equal(issue.number, 12);
  assert.equal(issue.state, "Done");
  assert.equal(issue.stateType, "completed");
  assert.deepEqual(issue.labels, ["tier:economy", "engine"]);
  assert.equal(issue.modelTier, "economy");
  assert.equal(issue.projectRef, "linear://P-WOS-15");
  assert.deepEqual(issue.blockedByRefs, ["linear://WOS-10"]);
  assert.equal(issue.completedAt, "2026-11-27T15:12:56.832Z");

  const project = resolved.get("linear://P-WOS-15");
  assert.ok(project);
  assert.equal(project.entityKind, "project");
  assert.equal(project.stateType, "started");
  assert.equal(project.modelTier, "frontier");
  assert.equal(project.projectRef, null);
  assert.deepEqual(project.blockedByRefs, []);
});

test("resolveWorkRefs batches one query per entity class and only returns requested URIs", async () => {
  const { adapter, calls } = harness((request) =>
    request.operation === "ResolveLinearIssues"
      ? data("issues", [
          { identifier: "WOS-1", title: "requested", updatedAt: "t", state: { name: "Todo", type: "unstarted" } },
          { identifier: "WOS-99", title: "unrequested extra", updatedAt: "t", state: { name: "Todo", type: "unstarted" } },
        ])
      : data("projects", []),
  );
  const resolved = await adapter.resolveWorkRefs(["linear://WOS-1", "linear://WOS-2"]);
  assert.deepEqual([...resolved.keys()], ["linear://WOS-1"]);
  assert.deepEqual(calls[0]?.variables["filter"], {
    or: [
      { team: { key: { eq: "WOS" } }, number: { eq: 1 } },
      { team: { key: { eq: "WOS" } }, number: { eq: 2 } },
    ],
  });
});

test("resolveWorkRefs ignores foreign/malformed input without dispatching any query", async () => {
  const { adapter, calls } = harness(() => ({ data: {} }));
  const resolved = await adapter.resolveWorkRefs([
    "wizwork://W-1",
    "https://linear.app/issue/WOS-1",
    "linear://not-an-issue",
    "",
  ]);
  assert.equal(resolved.size, 0);
  assert.equal(calls.length, 0);
  assert.deepEqual(await adapter.resolveWorkRefs([]), new Map());
});

test("resolveWorkRefs paginates until the cursor stalls and honors abort", async () => {
  let page = 0;
  const { adapter, calls } = harness(() => {
    page += 1;
    if (page === 1) {
      return data("issues", [
        { identifier: "WOS-1", title: "one", updatedAt: "t", state: { name: "Todo", type: "unstarted" } },
      ], true, "cursor-1");
    }
    return data("issues", [
      { identifier: "WOS-2", title: "two", updatedAt: "t", state: { name: "Todo", type: "unstarted" } },
    ], true, "cursor-1");
  });
  const resolved = await adapter.resolveWorkRefs(["linear://WOS-1", "linear://WOS-2"]);
  assert.equal(resolved.size, 2);
  assert.equal(calls.length, 2, "a non-advancing cursor must terminate pagination");
  assert.equal(calls[1]?.variables["after"], "cursor-1");

  const controller = new AbortController();
  controller.abort();
  const aborted = harness(() => ({ data: {} }));
  await assert.rejects(
    () => aborted.adapter.resolveWorkRefs(["linear://WOS-1"], { signal: controller.signal }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(aborted.calls.length, 0);
});

test("unknown issue state types fall back to `unstarted` instead of leaking an invalid stateType", async () => {
  const { adapter } = harness(() =>
    data("issues", [
      { identifier: "WOS-5", title: "weird", updatedAt: "t", state: { name: "Frozen", type: "frozen" } },
    ]),
  );
  const resolved = await adapter.resolveWorkRefs(["linear://WOS-5"]);
  assert.equal(resolved.get("linear://WOS-5")?.stateType, "unstarted");
  assert.equal(resolved.get("linear://WOS-5")?.state, "Frozen");
});

/* -------------------------------------------------------------------------------------------- */
/* listCompletedReceipts                                                                        */
/* -------------------------------------------------------------------------------------------- */

test("listCompletedReceipts reproduces the locked CUT3 completed-receipt fixture exactly", async () => {
  const { adapter, calls } = harness((request) =>
    request.operation === "CompletedLinearIssues"
      ? data("issues", [completedIssueNode()])
      : data("projects", []),
  );
  const receipts = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    sinceIso: "2026-11-27T00:00:00.000Z",
    untilIso: "2026-11-28T00:00:00.000Z",
  });
  assert.equal(receipts.length, 1);
  assert.deepEqual(receipts[0], CUT3_COMPLETED_RECEIPT_FIXTURE);
  const issueFilter = calls[0]?.variables["filter"] as Record<string, unknown>;
  assert.equal(
    (issueFilter["completedAt"] as Record<string, unknown>)["gt"],
    "2026-11-27T00:00:00.000Z",
  );
});

test("listCompletedReceipts enforces the exclusive-inclusive `(sinceIso, untilIso]` window", async () => {
  const build = (identifier: string, completedAt: string): Record<string, unknown> => ({
    identifier,
    title: identifier,
    description: "",
    updatedAt: completedAt,
    completedAt,
    state: { name: "Done", type: "completed" },
    labels: { nodes: [] },
    comments: { nodes: [] },
  });
  const { adapter } = harness((request) =>
    request.operation === "CompletedLinearIssues"
      ? data("issues", [
          build("WOS-1", "2026-11-27T15:00:00.000Z"),
          build("WOS-2", "2026-11-27T15:00:00.001Z"),
          build("WOS-3", "2026-11-27T16:00:00.000Z"),
        ])
      : data("projects", []),
  );
  const receipts = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    sinceIso: "2026-11-27T15:00:00.000Z",
    untilIso: "2026-11-27T16:00:00.000Z",
  });
  assert.deepEqual(
    receipts.map((receipt) => receipt.workRef.externalId),
    ["WOS-2", "WOS-3"],
  );
});

test("listCompletedReceipts cold-start omits the lower bound and mixes projects, sorted ascending", async () => {
  const { adapter, calls } = harness((request) => {
    if (request.operation === "CompletedLinearIssues") {
      return data("issues", [
        {
          identifier: "WOS-21",
          title: "later issue",
          description: "",
          updatedAt: "2026-11-27T17:00:00.000Z",
          completedAt: "2026-11-27T17:00:00.000Z",
          state: { name: "Done", type: "completed" },
          labels: { nodes: [{ id: "l", name: "tier:frontier" }] },
          comments: { nodes: [] },
        },
      ]);
    }
    return data("projects", [
      {
        id: "uuid-p-20",
        identifier: "P-WOS-20",
        name: "Earlier project",
        description: "project summary",
        updatedAt: "2026-11-27T16:00:00.000Z",
        completedAt: "2026-11-27T16:00:00.000Z",
        state: { id: "ps", name: "Completed", type: "completed" },
        labels: { nodes: [] },
        comments: {
          nodes: [
            {
              id: "pc1",
              body: "Completed the cut line, merged @ `abc1234`.",
              createdAt: "2026-11-27T16:00:00.000Z",
              updatedAt: "2026-11-27T16:00:00.000Z",
              url: null,
              author: null,
            },
          ],
        },
      },
    ]);
  });
  const receipts = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    untilIso: "2026-11-28T00:00:00.000Z",
  });
  assert.deepEqual(
    receipts.map((receipt) => receipt.workRef.uri),
    ["linear://P-WOS-20", "linear://WOS-21"],
  );
  const project = receipts[0];
  assert.ok(project);
  assert.equal(project.entityKind, "project");
  assert.equal(project.projectRef, null);
  assert.equal(project.modelTier, null);
  assert.deepEqual(project.referencedCommitShas, ["abc1234"]);
  assert.equal(receipts[1]?.modelTier, "frontier");
  const issueFilter = calls[0]?.variables["filter"] as Record<string, unknown>;
  assert.equal((issueFilter["completedAt"] as Record<string, unknown>)["gt"], undefined);
});

test("listCompletedReceipts applies a per-class `limit` clamp and rejects invalid windows", async () => {
  const { adapter } = harness((request) =>
    request.operation === "CompletedLinearIssues"
      ? data("issues", [
          {
            identifier: "WOS-1",
            title: "one",
            description: "",
            updatedAt: "2026-11-27T16:00:00.000Z",
            completedAt: "2026-11-27T16:00:00.000Z",
            state: { name: "Done", type: "completed" },
            labels: { nodes: [] },
            comments: { nodes: [] },
          },
          {
            identifier: "WOS-2",
            title: "two",
            description: "",
            updatedAt: "2026-11-27T16:30:00.000Z",
            completedAt: "2026-11-27T16:30:00.000Z",
            state: { name: "Done", type: "completed" },
            labels: { nodes: [] },
            comments: { nodes: [] },
          },
        ])
      : data("projects", []),
  );
  const limited = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    untilIso: "2026-11-28T00:00:00.000Z",
    limit: 1,
  });
  assert.equal(limited.length, 1);
  await assert.rejects(
    () => adapter.listCompletedReceipts({ teamKey: "", untilIso: "2026-11-28T00:00:00.000Z" }),
    LinearGraphQLError,
  );
  await assert.rejects(
    () => adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: "not-an-instant" }),
    LinearGraphQLError,
  );
});

/* -------------------------------------------------------------------------------------------- */
/* Committed sanitized live-shape GraphQL fixtures (`WOS-79`)                                    */
/* -------------------------------------------------------------------------------------------- */

test("listCompletedReceipts replays the sanitized live CompletedLinearProjects/Issues fixtures", async () => {
  const projectsFixture = COMPLETED_PROJECTS_RESPONSE.data.projects;
  const issuesFixture = COMPLETED_ISSUES_RESPONSE.data.issues;
  for (const node of projectsFixture.nodes) {
    assert.ok(
      node.comments.nodes.length <= COMPLETED_PROJECT_COMMENTS_WINDOW,
      "a captured project page must fit the bounded `comments` window",
    );
  }
  for (const node of issuesFixture.nodes) {
    assert.ok(
      node.comments.nodes.length <= COMPLETED_ISSUES_COMMENTS_WINDOW,
      "a captured issue page must fit the bounded `comments` window",
    );
  }

  const transport = createScriptedLinearTransport({
    handlers: [
      {
        name: "completed-issues",
        match: operationMatches("CompletedLinearIssues"),
        respond: respondWith(COMPLETED_ISSUES_RESPONSE),
      },
      {
        name: "completed-projects",
        match: operationMatches("CompletedLinearProjects"),
        respond: respondWith(COMPLETED_PROJECTS_RESPONSE),
      },
    ],
  });
  const adapter = createLinearExecutionAdapter({ transport });
  const receipts = await adapter.listCompletedReceipts({
    teamKey: FIXTURE_TEAM_KEY,
    sinceIso: FIXTURE_WINDOW.sinceIso,
    untilIso: FIXTURE_WINDOW.untilIso,
  });

  // Ascending by `completedAt`, issues and projects interleaved.
  assert.deepEqual(
    receipts.map((receipt) => receipt.workRef.uri),
    ["linear://P-WOS-102", "linear://P-WOS-101", "linear://WOS-101", "linear://WOS-102"],
  );

  const noReceiptProject = receipts[0];
  const closingProject = receipts[1];
  const closingIssue = receipts[2];
  const plainIssue = receipts[3];
  assert.ok(noReceiptProject && closingProject && closingIssue && plainIssue);

  // `P-WOS-101`: the latest *qualifying* comment wins, not the latest comment.
  assert.equal(closingProject.entityKind, "project");
  assert.equal(closingProject.title, "Sweeper guardrails");
  assert.match(closingProject.closingReceiptMarkdown ?? "", /d1e2f3a/);
  assert.deepEqual(closingProject.referencedCommitShas, ["d1e2f3a"]);
  assert.deepEqual(closingProject.referencedBranches, ["dev/p-wos-101-guardrails"]);
  assert.deepEqual(closingProject.labels, ["Improvement", "metabolism"]);
  assert.equal(closingProject.modelTier, null);
  assert.equal(closingProject.projectRef, null);

  // `P-WOS-102`: no qualifying comment -> the contract permits a missing closing receipt.
  assert.equal(noReceiptProject.closingReceiptMarkdown, null);
  assert.deepEqual(noReceiptProject.referencedCommitShas, []);

  // `WOS-101`: closing receipt, tier label, and cut-line project linkage all survive mapping.
  assert.equal(closingIssue.entityKind, "issue");
  assert.equal(closingIssue.projectRef, "linear://P-WOS-101");
  assert.equal(closingIssue.modelTier, "frontier");
  assert.deepEqual(closingIssue.referencedCommitShas, ["abc1234"]);
  assert.deepEqual(closingIssue.referencedBranches, ["dev/wos-101-guardrail"]);
  assert.equal(plainIssue.modelTier, "economy");
  assert.equal(plainIssue.projectRef, "linear://P-WOS-102");
  assert.equal(plainIssue.closingReceiptMarkdown, null);

  // The adapter must build exactly the request variables committed alongside the fixtures, so a
  // filter/page-size drift breaks here rather than live.
  const issueCall = findCall(transport, operationMatches("CompletedLinearIssues"));
  const projectCall = findCall(transport, operationMatches("CompletedLinearProjects"));
  assert.ok(issueCall !== undefined);
  assert.ok(projectCall !== undefined);
  assert.equal(COMPLETED_ISSUES_REQUEST.first, COMPLETED_ISSUES_PAGE_SIZE);
  assert.equal(COMPLETED_PROJECTS_REQUEST.first, COMPLETED_PROJECTS_PAGE_SIZE);
  assert.deepEqual(issueCall.variables, COMPLETED_ISSUES_REQUEST);
  assert.deepEqual(projectCall.variables, COMPLETED_PROJECTS_REQUEST);
  assert.equal(
    "team" in (projectCall.variables["filter"] as Record<string, unknown>),
    false,
    "the committed projects request must never carry `ProjectFilter.team`",
  );
});

test("listCompletedReceipts classifies the live ProjectFilter.team BAD_USER_INPUT envelope", async () => {
  const { adapter } = harness((request) =>
    request.operation === "CompletedLinearIssues"
      ? COMPLETED_ISSUES_RESPONSE
      : PROJECT_FILTER_TEAM_ERROR_RESPONSE,
  );
  await assert.rejects(
    () =>
      adapter.listCompletedReceipts({
        teamKey: FIXTURE_TEAM_KEY,
        sinceIso: FIXTURE_WINDOW.sinceIso,
        untilIso: FIXTURE_WINDOW.untilIso,
      }),
    (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.equal(error.operation, "CompletedLinearProjects");
      assert.equal(error.errors?.[0]?.extensions?.["code"], "BAD_USER_INPUT");
      assert.match(error.message, /Field "team" is not defined by type "ProjectFilter"/);
      return true;
    },
  );
});

test("listCompletedReceipts classifies the live `too complex` rejection envelope", async () => {
  const { adapter } = harness((request) =>
    request.operation === "CompletedLinearIssues"
      ? COMPLETED_ISSUES_RESPONSE
      : QUERY_TOO_COMPLEX_ERROR_RESPONSE,
  );
  await assert.rejects(
    () =>
      adapter.listCompletedReceipts({
        teamKey: FIXTURE_TEAM_KEY,
        sinceIso: FIXTURE_WINDOW.sinceIso,
        untilIso: FIXTURE_WINDOW.untilIso,
      }),
    (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.equal(error.operation, "CompletedLinearProjects");
      assert.match(error.message, /Query is too complex: 12505 > 10000/);
      return true;
    },
  );
});

test("the live fetch transport surfaces the sanitized HTTP 400 body verbatim", async () => {
  const recording = createRecordingFetch({
    status: 400,
    body: JSON.parse(PROJECT_FILTER_TEAM_HTTP_400_BODY) as unknown,
  });
  const adapter = new LinearExecutionAdapter({
    fetchImpl: recording.fetchImpl,
    apiKey: "fixture-api-key",
    endpoint: "https://api.linear.invalid/graphql",
  });
  await assert.rejects(
    () =>
      adapter.listCompletedReceipts({
        teamKey: FIXTURE_TEAM_KEY,
        sinceIso: FIXTURE_WINDOW.sinceIso,
        untilIso: FIXTURE_WINDOW.untilIso,
      }),
    (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.equal(error.operation, "CompletedLinearIssues");
      assert.equal(error.status, 400);
      assert.match(error.message, /Linear GraphQL HTTP 400/);
      assert.match(error.message, /BAD_USER_INPUT/);
      assert.match(error.message, /Field \\"team\\" is not defined by type \\"ProjectFilter\\"/);
      return true;
    },
  );
  assert.equal(recording.calls.length, 1, "the 400 aborts the scan before the projects page");
  assert.equal(recording.calls[0]?.init?.method, "POST");
});

/* -------------------------------------------------------------------------------------------- */
/* listEscalationThreads                                                                        */
/* -------------------------------------------------------------------------------------------- */

test("listEscalationThreads reproduces the locked CUT3 escalation fixture exactly", async () => {
  const { adapter, calls } = harness((request) => {
    assert.equal(request.operation, "LinearEscalationComments");
    return data("comments", [escalationCommentNode()]);
  });
  const threads = await adapter.listEscalationThreads({
    teamKey: "WOS",
    sinceIso: "2026-11-27T00:00:00.000Z",
    untilIso: "2026-11-28T00:00:00.000Z",
  });
  assert.equal(threads.length, 1);
  assert.deepEqual(threads[0], CUT3_ESCALATION_RECEIPT_FIXTURE);
  assert.equal(calls.length, 1);
});

test("listEscalationThreads only harvests marker comments and derives `resolved` from issue state", async () => {
  const base = escalationCommentNode();
  const { adapter } = harness(() =>
    data("comments", [
      { ...base, id: "c-open", issue: { ...(base["issue"] as Record<string, unknown>), state: { name: "Todo", type: "unstarted" } } },
      { ...base, id: "c-noise", body: "Regular progress note without the circuit breaker." },
      { ...base, id: "c-lower", body: "[needs frontier] lowercase marker still counts." },
      { ...base, id: "c-old", createdAt: "2026-11-26T00:00:00.000Z" },
    ]),
  );
  const threads = await adapter.listEscalationThreads({
    teamKey: "WOS",
    sinceIso: "2026-11-27T00:00:00.000Z",
    untilIso: "2026-11-28T00:00:00.000Z",
  });
  assert.deepEqual(threads.map((thread) => thread.commentId), ["c-open", "c-lower"]);
  assert.equal(threads[0]?.resolved, false);
  assert.equal(threads[1]?.resolved, true);
});

/* -------------------------------------------------------------------------------------------- */
/* fileQuarantinedFinding                                                                       */
/* -------------------------------------------------------------------------------------------- */

interface QuarantineTeamConfig {
  readonly issues?: readonly Record<string, unknown>[];
  readonly labels?: readonly { id: string; name: string }[];
  readonly states?: readonly { id: string; name: string; type: string }[];
  readonly createdStateType?: string;
  readonly createdStateName?: string;
}

function quarantineHandler(config: QuarantineTeamConfig): Handler {
  return (request) => {
    switch (request.operation) {
      case "OpenQuarantineIssues":
        return data("issues", config.issues ?? []);
      case "TeamQuarantineContext":
        return {
          data: {
            teams: {
              nodes: [
                {
                  id: "team-wos",
                  key: "WOS",
                  name: "WizOS",
                  states: {
                    nodes: config.states ?? [
                      { id: "state-todo", name: "Todo", type: "unstarted" },
                      { id: "state-backlog", name: "Backlog", type: "backlog" },
                      { id: "state-done", name: "Done", type: "completed" },
                    ],
                  },
                  labels: {
                    nodes: config.labels ?? [
                      { id: "label-finding", name: "finding" },
                      { id: "label-wikiwiz", name: "wikiwiz" },
                    ],
                  },
                },
              ],
            },
          },
        };
      case "CreateLinearLabel":
        return {
          data: {
            issueLabelCreate: {
              success: true,
              issueLabel: { id: `label-created-${String((request.variables["input"] as Record<string, unknown>)["name"])}` },
            },
          },
        };
      case "ResolveQuarantineProject":
        return { data: { projects: { nodes: [{ id: "project-p-wos-17", identifier: "P-WOS-17" }] } } };
      case "CreateQuarantinedFinding": {
        const input = request.variables["input"] as Record<string, unknown>;
        return {
          data: {
            issueCreate: {
              success: true,
              issue: {
                id: "uuid-new-finding",
                identifier: "WOS-42",
                title: input["title"],
                url: "https://linear.app/wizmodget/issue/WOS-42",
                state: {
                  id: "state-backlog",
                  name: config.createdStateName ?? "Backlog",
                  type: config.createdStateType ?? "backlog",
                },
              },
            },
          },
        };
      }
      default:
        throw new Error(`unexpected operation in test: ${request.operation}`);
    }
  };
}

test("fileQuarantinedFinding enforces every §6 quarantine invariant on creation", async () => {
  const { adapter, calls } = harness(quarantineHandler({}));
  const submission = CUT3_QUARANTINED_FINDING_FIXTURE;
  const receipt = await adapter.fileQuarantinedFinding(submission);

  assert.equal(receipt.created, true);
  assert.equal(receipt.workRef.uri, "linear://WOS-42");
  assert.equal(receipt.stateType, "backlog");
  assert.equal(receipt.state, "Backlog");
  assert.equal(receipt.dedupKey, submission.dedupKey);
  assert.equal(receipt.title.startsWith("[Triage] "), true);
  assert.equal(receipt.title.includes("[Economy]"), false);
  assert.equal(receipt.url, "https://linear.app/wizmodget/issue/WOS-42");

  assert.deepEqual(calls.map((call) => call.operation), [
    "OpenQuarantineIssues",
    "TeamQuarantineContext",
    "CreateLinearLabel",
    "ResolveQuarantineProject",
    "CreateQuarantinedFinding",
  ]);

  const createInput = calls.at(-1)?.variables["input"] as Record<string, unknown>;
  assert.equal(createInput["teamId"], "team-wos");
  assert.equal(createInput["stateId"], "state-backlog", "must file into the Backlog state, never the default Todo state");
  assert.equal(createInput["projectId"], "project-p-wos-17");
  assert.deepEqual(createInput["labelIds"], [
    "label-finding",
    "label-created-metabolism",
    "label-wikiwiz",
  ]);
  const description = createInput["description"] as string;
  assert.match(description, />>> Agent notes/);
  assert.ok(description.includes(submission.dedupKey));
  assert.ok(description.includes("wiki/specs/spec-node-anatomy-and-ontology.md"));
  assert.equal(description.includes("tier:economy"), false);
  assert.equal(description.includes("tier:frontier"), false);
  assert.deepEqual(buildQuarantinedFindingDescription(submission), description);
});

test("fileQuarantinedFinding coalesces on dedupKey with zero mutations", async () => {
  const { adapter, calls } = harness(
    quarantineHandler({
      issues: [
        {
          id: "uuid-existing",
          identifier: "WOS-7",
          title: "[Triage] Stale delivery badge on spec-node-anatomy-and-ontology after Cut 1 completion",
          description: `Blah.\n\n>>> Agent notes\n\n* **Dedup key:** \`${CUT3_QUARANTINED_FINDING_FIXTURE.dedupKey}\``,
          url: "https://linear.app/wizmodget/issue/WOS-7",
          state: { id: "state-backlog", name: "Backlog", type: "backlog" },
        },
      ],
    }),
  );
  const receipt = await adapter.fileQuarantinedFinding(CUT3_QUARANTINED_FINDING_FIXTURE);
  assert.equal(receipt.created, false);
  assert.equal(receipt.workRef.uri, "linear://WOS-7");
  assert.equal(receipt.stateType, "backlog");
  assert.equal(receipt.dedupKey, CUT3_QUARANTINED_FINDING_FIXTURE.dedupKey);
  assert.deepEqual(calls.map((call) => call.operation), ["OpenQuarantineIssues"]);
});

test("fileQuarantinedFinding reports `triage` for findings a human already moved to Triage", async () => {
  const { adapter } = harness(
    quarantineHandler({
      issues: [
        {
          identifier: "WOS-8",
          title: "[Triage] drift",
          description: CUT3_QUARANTINED_FINDING_FIXTURE.dedupKey,
          url: null,
          state: { id: "state-triage", name: "Triage", type: "triage" },
        },
      ],
    }),
  );
  const receipt = await adapter.fileQuarantinedFinding(CUT3_QUARANTINED_FINDING_FIXTURE);
  assert.equal(receipt.created, false);
  assert.equal(receipt.stateType, "triage");
  assert.equal(receipt.state, "Triage");
  assert.equal(receipt.url, undefined);
});

test("fileQuarantinedFinding refuses a filing that did not land in Backlog", async () => {
  const { adapter } = harness(quarantineHandler({ createdStateType: "unstarted", createdStateName: "Todo" }));
  await assert.rejects(
    () => adapter.fileQuarantinedFinding(CUT3_QUARANTINED_FINDING_FIXTURE),
    (error: unknown) =>
      error instanceof LinearGraphQLError &&
      error.operation === "CreateQuarantinedFinding" &&
      /instead of `Backlog`/.test(error.message),
  );
});

test("fileQuarantinedFinding refuses when the team has no Backlog state", async () => {
  const { adapter } = harness(
    quarantineHandler({ states: [{ id: "state-todo", name: "Todo", type: "unstarted" }] }),
  );
  await assert.rejects(
    () => adapter.fileQuarantinedFinding(CUT3_QUARANTINED_FINDING_FIXTURE),
    (error: unknown) => error instanceof LinearGraphQLError && /no `Backlog` workflow state/.test(error.message),
  );
});

test("fileQuarantinedFinding rejects empty dedupKey/teamKey and malformed projectRefs", async () => {
  const { adapter, calls } = harness(quarantineHandler({}));
  const base = CUT3_QUARANTINED_FINDING_FIXTURE;
  await assert.rejects(
    () => adapter.fileQuarantinedFinding({ ...base, dedupKey: "   " }),
    LinearGraphQLError,
  );
  await assert.rejects(
    () => adapter.fileQuarantinedFinding({ ...base, teamKey: " " }),
    LinearGraphQLError,
  );
  assert.equal(calls.length, 0);
  await assert.rejects(
    () => adapter.fileQuarantinedFinding({ ...base, projectRef: "linear://WOS-42" }),
    (error: unknown) => error instanceof LinearGraphQLError && /project URI/.test(error.message),
  );
});

test("fileQuarantinedFinding aborts before any transport call", async () => {
  const { adapter, calls } = harness(quarantineHandler({}));
  const controller = new AbortController();
  controller.abort();
  const submission: QuarantinedFindingSubmission = {
    ...CUT3_QUARANTINED_FINDING_FIXTURE,
    signal: controller.signal,
  };
  await assert.rejects(
    () => adapter.fileQuarantinedFinding(submission),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
  assert.equal(calls.length, 0);
});

/* -------------------------------------------------------------------------------------------- */
/* Pure extraction / formatting helpers                                                          */
/* -------------------------------------------------------------------------------------------- */

test("extractCommitShas rejects hex-only words and all-digit tokens", () => {
  assert.deepEqual(extractCommitShas("Landed @ `de7ccb4` and `1805b32`."), ["de7ccb4", "1805b32"]);
  assert.deepEqual(extractCommitShas("deadbeef added faded decades"), []);
  assert.deepEqual(extractCommitShas("20261127 and 1234567 and 12345678"), []);
  // The locked CUT3 git fixture's short SHA is all digits; explicit SHA context still accepts it.
  assert.deepEqual(extractCommitShas("Landed @ `5605488`."), ["5605488"]);
  assert.deepEqual(
    extractCommitShas("`5605488000000000000000000000000000000015`"),
    ["5605488000000000000000000000000000000015"],
  );
  assert.deepEqual(extractCommitShas("SHA `DE7CCB4` duplicated `de7ccb4`"), ["de7ccb4"]);
  assert.deepEqual(extractCommitShas(""), []);
});

test("extractBranchNames rejects file paths, npm scopes, URLs, and tree prose", () => {
  assert.deepEqual(
    extractBranchNames(
      "Landed `dev/wos-12-economy-implement-wikiwizcli-verify` onto `main`; see `packages/core/src/execution/linear-adapter.ts`, `@wikiwiz/cli`, https://linear.app/x/y and `wiki/specs/foo.md`.",
    ),
    ["dev/wos-12-economy-implement-wikiwizcli-verify"],
  );
  assert.deepEqual(extractBranchNames("`feature/a-b` and `bugfix/c`"), ["feature/a-b", "bugfix/c"]);
  assert.deepEqual(extractBranchNames("82/82 cold/warm passed"), []);
  assert.deepEqual(extractBranchNames("nope no slashes here"), []);
});

test("isEscalationComment is marker-based and case-insensitive", () => {
  assert.equal(isEscalationComment("[NEEDS FRONTIER] blocked"), true);
  assert.equal(isEscalationComment("prefix [needs frontier] suffix"), true);
  assert.equal(isEscalationComment("no marker"), false);
});

test("selectClosingReceiptComment picks the latest receipt-like comment", () => {
  const comments = [
    { id: "c1", body: "progress", createdAt: "2026-11-27T10:00:00.000Z", updatedAt: "2026-11-27T10:00:00.000Z", url: null, author: null },
    { id: "c2", body: "still working", createdAt: "2026-11-27T11:00:00.000Z", updatedAt: "2026-11-27T11:00:00.000Z", url: null, author: null },
  ];
  assert.equal(selectClosingReceiptComment(comments), null);
  const withReceipt = [
    ...comments,
    { id: "c3", body: "Landed onto main @ `de7ccb4`.", createdAt: "2026-11-27T12:00:00.000Z", updatedAt: "2026-11-27T12:00:00.000Z", url: null, author: null },
  ];
  assert.equal(selectClosingReceiptComment(withReceipt)?.id, "c3");
});
