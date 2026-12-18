/**
 * Sanitized real-shape Linear GraphQL payload fixtures (`WOS-79`).
 *
 * Captured while repairing the `Sweeper`'s live Linear scan (`P-WOS-43`,
 * `future-sprint-prove-the-sweeper-s-live-linear-path-o`,
 * `landmine-linear-projectfilter-accessible-teams`) and then sanitized: identifiers, names, URLs,
 * and comment bodies are invented, while Linear's envelope shape (`{ data }` / `{ errors }`),
 * nullability, connection wrappers, and every field `LinearExecutionAdapter` reads are preserved.
 *
 * Why they exist: the offline suites used to assert against hand-built nodes, so a server-side
 * response-shape change (or a filter/query-shape regression) stayed invisible until a human
 * clicked `Sweep` and `.wikiwiz/telemetry.sqlite#metabolism_runs` recorded `status: "failed"`.
 * Replaying these envelopes through `LinearExecutionAdapter.listCompletedReceipts(...)` catches
 * both classes of drift with zero network access.
 *
 * Naming note: Linear's `Project` type exposes `status { ... }` (`ProjectStatus`), while issues
 * expose `state { ... }` (`WorkflowState`). The project fixtures keep both spellings on purpose:
 * `status` is what the live schema returns, and `state` is what older serialized captures (and
 * the shared test double in `../test-helpers.ts`) call the same projection. The receipt mapper
 * reads neither — it only needs `completedAt`, comments, and labels — so the fixtures prove that
 * unselected extra fields (`accessibleTeams`, `lead`, `team`) are ignored rather than required.
 */

/** Team key every fixture is scoped to (`WOS`, the `WizOS` team). */
export const FIXTURE_TEAM_KEY = "WOS";

/** `(sinceIso, untilIso]` window the fixture nodes are completed inside. */
export const FIXTURE_WINDOW = {
  sinceIso: "2026-11-27T00:00:00.000Z",
  untilIso: "2026-11-28T00:00:00.000Z",
} as const;

/**
 * `CompletedLinearProjects` request variables the adapter must build for {@link FIXTURE_WINDOW}.
 *
 * `filter.accessibleTeams.some` is the live-safe team scope (`ProjectFilter` has no `team`
 * field); `first` stays at `COMPLETED_PROJECTS_PAGE_SIZE`, pinned by the adapter tests.
 */
export const COMPLETED_PROJECTS_REQUEST = {
  filter: {
    accessibleTeams: { some: { key: { eq: FIXTURE_TEAM_KEY } } },
    completedAt: { lte: FIXTURE_WINDOW.untilIso, gt: FIXTURE_WINDOW.sinceIso },
  },
  first: 10,
  after: null,
} as const;

/** `CompletedLinearIssues` request variables the adapter must build for {@link FIXTURE_WINDOW}. */
export const COMPLETED_ISSUES_REQUEST = {
  filter: {
    team: { key: { eq: FIXTURE_TEAM_KEY } },
    completedAt: { lte: FIXTURE_WINDOW.untilIso, gt: FIXTURE_WINDOW.sinceIso },
  },
  first: 10,
  after: null,
} as const;

/**
 * Sanitized `CompletedLinearProjects` response envelope.
 *
 * Mirrors what Linear returned once the query was scoped by `accessibleTeams.some` and paged at
 * `first: 10`: two completed projects. `P-WOS-101` carries a closing receipt followed by a
 * later non-receipt comment (selection must pick the latest *qualifying* comment);
 * `P-WOS-102` carries no qualifying comment at all (selection must return `null`).
 */
export const COMPLETED_PROJECTS_RESPONSE = {
  data: {
    projects: {
      nodes: [
        {
          id: "uuid-fixture-project-101",
          identifier: "P-WOS-101",
          name: "Sweeper guardrails",
          description: "Harden the live Linear path so on-demand sweeps stop failing silently.",
          summary: "Harden the live Linear path so on-demand sweeps stop failing silently.",
          url: "https://linear.app/wizmodget/project/p-wos-101",
          updatedAt: "2026-11-27T18:05:00.000Z",
          completedAt: "2026-11-27T18:05:00.000Z",
          status: {
            id: "fixture-project-status-completed",
            name: "Completed",
            type: "completed",
          },
          state: {
            id: "fixture-project-status-completed",
            name: "Completed",
            type: "completed",
          },
          lead: { id: "uuid-fixture-user-lead", name: "Fixture Lead" },
          accessibleTeams: {
            nodes: [{ id: "fixture-team-wos", key: FIXTURE_TEAM_KEY, name: "WizOS" }],
          },
          labels: {
            nodes: [
              { id: "label-fixture-improvement", name: "Improvement" },
              { id: "label-fixture-metabolism", name: "metabolism" },
            ],
          },
          comments: {
            nodes: [
              {
                id: "fixture-project-comment-101-kickoff",
                body: "Cut line opened; fixtures will land with the adapter hardening.",
                createdAt: "2026-11-27T16:00:00.000Z",
                updatedAt: "2026-11-27T16:00:00.000Z",
                url: "https://linear.app/wizmodget/project/p-wos-101#comment-1",
                user: { name: "Fixture Worker" },
                botActor: null,
              },
              {
                id: "fixture-project-comment-101-progress",
                body: "Fixtures replayed offline; budget guard green.",
                createdAt: "2026-11-27T17:30:00.000Z",
                updatedAt: "2026-11-27T17:30:00.000Z",
                url: "https://linear.app/wizmodget/project/p-wos-101#comment-2",
                user: { name: "Fixture Worker" },
                botActor: null,
              },
              {
                id: "fixture-project-comment-101-closing",
                body: "Cut line merged @ `d1e2f3a` on `dev/p-wos-101-guardrails`; `./Scripts/verify.sh` green.",
                createdAt: "2026-11-27T18:04:00.000Z",
                updatedAt: "2026-11-27T18:04:00.000Z",
                url: "https://linear.app/wizmodget/project/p-wos-101#comment-3",
                user: null,
                botActor: { name: "WikiWiz" },
              },
              {
                id: "fixture-project-comment-101-thanks",
                body: "Thanks — closing out.",
                createdAt: "2026-11-27T18:05:00.000Z",
                updatedAt: "2026-11-27T18:05:00.000Z",
                url: "https://linear.app/wizmodget/project/p-wos-101#comment-4",
                user: { name: "Fixture Reviewer" },
                botActor: null,
              },
            ],
          },
        },
        {
          id: "uuid-fixture-project-102",
          identifier: "P-WOS-102",
          name: "Vault hygiene pass",
          description: "Prune duplicate notes and stale digests.",
          summary: "Prune duplicate notes and stale digests.",
          url: "https://linear.app/wizmodget/project/p-wos-102",
          updatedAt: "2026-11-27T12:00:00.000Z",
          completedAt: "2026-11-27T12:00:00.000Z",
          status: {
            id: "fixture-project-status-completed",
            name: "Completed",
            type: "completed",
          },
          state: {
            id: "fixture-project-status-completed",
            name: "Completed",
            type: "completed",
          },
          lead: { id: "uuid-fixture-user-lead", name: "Fixture Lead" },
          accessibleTeams: {
            nodes: [{ id: "fixture-team-wos", key: FIXTURE_TEAM_KEY, name: "WizOS" }],
          },
          labels: { nodes: [{ id: "label-fixture-wikiwiz", name: "wikiwiz" }] },
          comments: {
            nodes: [
              {
                id: "fixture-project-comment-102-progress",
                body: "Digests regenerated; vault graph check clean.",
                createdAt: "2026-11-27T11:30:00.000Z",
                updatedAt: "2026-11-27T11:30:00.000Z",
                url: null,
                user: { name: "Fixture Worker" },
                botActor: null,
              },
            ],
          },
        },
      ],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  },
} as const;

/**
 * Sanitized `CompletedLinearIssues` response envelope.
 *
 * Mirrors the narrowed completed-scan selection (no `inverseRelations`) at `first: 10`:
 * `WOS-101` closes with a commit-bearing receipt followed by a later non-receipt comment;
 * `WOS-102` closes without any qualifying comment.
 */
export const COMPLETED_ISSUES_RESPONSE = {
  data: {
    issues: {
      nodes: [
        {
          id: "uuid-fixture-issue-101",
          identifier: "WOS-101",
          title: "Harvest completed receipts without blowing the complexity cap",
          description: "Bound the completed scan and replay sanitized live fixtures offline.",
          url: "https://linear.app/wizmodget/issue/WOS-101",
          updatedAt: "2026-11-27T20:40:00.000Z",
          completedAt: "2026-11-27T20:40:00.000Z",
          state: { id: "fixture-state-done", name: "Done", type: "completed" },
          team: { id: "fixture-team-wos", key: FIXTURE_TEAM_KEY, name: "WizOS" },
          labels: {
            nodes: [
              { id: "label-fixture-frontier", name: "tier:frontier" },
              { id: "label-fixture-eval", name: "eval" },
            ],
          },
          project: {
            id: "uuid-fixture-project-101",
            identifier: "P-WOS-101",
            name: "Sweeper guardrails",
          },
          comments: {
            nodes: [
              {
                id: "fixture-issue-comment-101-kickoff",
                body: "Picked up; will land with the fixture suite.",
                createdAt: "2026-11-27T19:00:00.000Z",
                updatedAt: "2026-11-27T19:00:00.000Z",
                url: "https://linear.app/wizmodget/issue/WOS-101#comment-1",
                user: { name: "Fixture Worker" },
                botActor: null,
              },
              {
                id: "fixture-issue-comment-101-closing",
                body: "Landed @ `abc1234` on `dev/wos-101-guardrail`; verify green.",
                createdAt: "2026-11-27T20:39:00.000Z",
                updatedAt: "2026-11-27T20:39:00.000Z",
                url: "https://linear.app/wizmodget/issue/WOS-101#comment-2",
                user: { name: "Fixture Worker" },
                botActor: null,
              },
              {
                id: "fixture-issue-comment-101-ack",
                body: "Ack — closing out.",
                createdAt: "2026-11-27T20:40:00.000Z",
                updatedAt: "2026-11-27T20:40:00.000Z",
                url: "https://linear.app/wizmodget/issue/WOS-101#comment-3",
                user: { name: "Fixture Reviewer" },
                botActor: null,
              },
            ],
          },
        },
        {
          id: "uuid-fixture-issue-102",
          identifier: "WOS-102",
          title: "Regenerate L1 digests for the vault hygiene wave",
          description: "Regenerate digests after the prune pass.",
          url: "https://linear.app/wizmodget/issue/WOS-102",
          updatedAt: "2026-11-27T21:10:00.000Z",
          completedAt: "2026-11-27T21:10:00.000Z",
          state: { id: "fixture-state-done", name: "Done", type: "completed" },
          team: { id: "fixture-team-wos", key: FIXTURE_TEAM_KEY, name: "WizOS" },
          labels: { nodes: [{ id: "label-fixture-economy", name: "tier:economy" }] },
          project: {
            id: "uuid-fixture-project-102",
            identifier: "P-WOS-102",
            name: "Vault hygiene pass",
          },
          comments: {
            nodes: [
              {
                id: "fixture-issue-comment-102-note",
                body: "Digests regenerated; no follow-ups.",
                createdAt: "2026-11-27T21:05:00.000Z",
                updatedAt: "2026-11-27T21:05:00.000Z",
                url: null,
                user: { name: "Fixture Worker" },
                botActor: null,
              },
            ],
          },
        },
      ],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  },
} as const;

/**
 * Live `BAD_USER_INPUT` envelope for the `ProjectFilter.team` trap.
 *
 * This is the exact failure shape `landmine-linear-projectfilter-accessible-teams` documents:
 * `filter: { team: ... }` on `projects(...)` is rejected with HTTP 400 before any data returns.
 */
export const PROJECT_FILTER_TEAM_ERROR_RESPONSE = {
  errors: [
    {
      message: 'Field "team" is not defined by type "ProjectFilter".',
      path: ["projects"],
      extensions: {
        code: "BAD_USER_INPUT",
        userPresentableMessage: 'Field "team" is not defined by type "ProjectFilter".',
        type: "graphql error",
      },
    },
  ],
} as const;

/** Live complexity rejection for the pre-fix completed-projects page (`first: 50`). */
export const QUERY_TOO_COMPLEX_ERROR_RESPONSE = {
  errors: [
    {
      message: "Query is too complex: 12505 > 10000.",
      path: ["projects"],
      extensions: {
        code: "BAD_USER_INPUT",
        userPresentableMessage: "Query is too complex: 12505 > 10000.",
        type: "graphql error",
      },
    },
  ],
} as const;

/**
 * Raw HTTP 400 body for the `ProjectFilter.team` trap, as `createFetchLinearGraphQLTransport`
 * would read it from `Response.text()` before parsing.
 */
export const PROJECT_FILTER_TEAM_HTTP_400_BODY = JSON.stringify(
  PROJECT_FILTER_TEAM_ERROR_RESPONSE,
);
