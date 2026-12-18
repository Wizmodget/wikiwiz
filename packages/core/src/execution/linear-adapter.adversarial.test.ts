/**
 * Independent adversarial suite for `@wikiwiz/core/execution/linear-adapter`.
 * (`WOS-17`, `[Economy]`, `Cut 3`.)
 *
 * Derived from:
 * - `packages/core/src/contracts/execution.ts` (`FullExecutionAdapterContract`,
 *   `ExecutionScanWindow` = `(sinceIso, untilIso]`, `QuarantinedFindingReceipt`)
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §3 (V1 `linear://` adapter)
 * - `wiki/specs/spec-context-compiler-and-metabolism.md` §2 Speed 1/Speed 2
 * - `AGENTS.md` §3 Rule 4 (`[NEEDS FRONTIER]` circuit-breaker) and §6 (`[Triage]` + `finding`
 *   `Backlog` quarantine; never self-routed as `[Economy]`/`[Frontier]`)
 *
 * Every case injects a scripted `LinearGraphQLTransport` keyed on the GraphQL `operation` name,
 * so the suite is deterministic and performs zero network calls. Assertions describe the locked
 * contract, never the implementation's current quirks.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { ExecutionScanWindow, QuarantinedFindingSubmission } from "../contracts/execution.js";
import type { ProvenanceRef } from "../contracts/proposals.js";
import {
  COMPLETED_ISSUES_COMMENTS_WINDOW,
  COMPLETED_ISSUES_PAGE_SIZE,
  COMPLETED_ISSUES_QUERY,
  COMPLETED_PROJECT_COMMENTS_WINDOW,
  COMPLETED_PROJECTS_PAGE_SIZE,
  COMPLETED_PROJECTS_QUERY,
  LINEAR_ESCALATION_MARKER,
  LINEAR_GRAPHQL_COMPLEXITY_CEILING,
  buildQuarantinedFindingDescription,
  createLinearExecutionAdapter,
  extractBranchNames,
  extractCommitShas,
  isEscalationComment,
  selectClosingReceiptComment,
} from "./linear-adapter.js";
import type { LinearReceiptComment } from "./linear-adapter.js";
import { LinearGraphQLError } from "./linear-graphql-client.js";
import type {
  RawIssueInput,
  RecordedLinearCall,
  ScriptedLinearHandler,
} from "./test-helpers.js";
import {
  collectStrings,
  connection,
  countCalls,
  createScriptedLinearTransport,
  envelope,
  findCall,
  issuesEnvelope,
  missingEnvFilePath,
  operationMatches,
  pageInfo,
  rawComment,
  rawIssue,
  rawIssueCreatePayload,
  rawIssueLabelCreatePayload,
  rawProject,
  rawTeam,
  rawWorkflowStateLadder,
  trapFetch,
  withEnvVar,
} from "./test-helpers.js";

/* ------------------------------------------------------------------------------------------- */
/* Deterministic fixture helpers                                                                */
/* ------------------------------------------------------------------------------------------- */

const SINCE = "2026-11-01T00:00:00.000Z";
const UNTIL = "2026-11-30T00:00:00.000Z";
const BETWEEN_EARLY = "2026-11-10T00:00:00.000Z";
const BETWEEN_LATE = "2026-11-20T00:00:00.000Z";

function plusMs(iso: string, deltaMs: number): string {
  return new Date(Date.parse(iso) + deltaMs).toISOString();
}

function completedIssue(identifier: string, completedAt: string, extra: Partial<RawIssueInput> = {}) {
  return rawIssue({
    identifier,
    title: `Issue ${identifier}`,
    completedAt,
    ...extra,
  });
}

function resolveScenario(
  handlers: readonly ScriptedLinearHandler[],
  options: { readonly pageSize?: number; readonly maxPages?: number } = {},
) {
  const transport = createScriptedLinearTransport({ handlers });
  const adapter = createLinearExecutionAdapter({
    transport,
    ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
  });
  return { transport, adapter };
}

function receiptScenario(
  issues: readonly Readonly<Record<string, unknown>>[],
  projects: readonly Readonly<Record<string, unknown>>[] = [],
  options: { readonly pageSize?: number; readonly maxPages?: number } = {},
) {
  return resolveScenario(
    [
      {
        name: "completed-issues",
        match: operationMatches("CompletedLinearIssues"),
        respond: () => envelope({ issues: connection(issues) }),
      },
      {
        name: "completed-projects",
        match: operationMatches("CompletedLinearProjects"),
        respond: () => envelope({ projects: connection(projects) }),
      },
    ],
    options,
  );
}

function escalationScenario(comments: readonly Readonly<Record<string, unknown>>[]) {
  return resolveScenario([
    {
      name: "escalation-comments",
      match: operationMatches("LinearEscalationComments"),
      respond: () => envelope({ comments: connection(comments) }),
    },
  ]);
}

function escalationComment(
  id: string,
  body: string,
  createdAt: string,
  issue: RawIssueInput,
  authorName: string | null = "Economy Worker",
) {
  return rawComment({ id, body, createdAt, authorName, issue });
}

/** Quarantine filing scenario: open-scan → team context → labels → project → create mutation. */
function quarantineScenario(
  options: {
    readonly openIssueNodes?: readonly Readonly<Record<string, unknown>>[];
    readonly teamLabels?: readonly string[];
    readonly states?: readonly Readonly<Record<string, unknown>>[];
    readonly projectNodes?: readonly Readonly<Record<string, unknown>>[];
    readonly createdStateName?: string;
    readonly createdStateType?: string;
  } = {},
) {
  const teamLabels = options.teamLabels ?? ["finding", "wikiwiz", "metabolism"];
  const handlers: ScriptedLinearHandler[] = [
    {
      name: "OpenQuarantineIssues",
      match: operationMatches("OpenQuarantineIssues"),
      respond: () => issuesEnvelope(options.openIssueNodes ?? []),
    },
    {
      name: "TeamQuarantineContext",
      match: operationMatches("TeamQuarantineContext"),
      respond: () =>
        envelope({
          teams: {
            nodes: [
              rawTeam(
                "WOS",
                options.states ?? rawWorkflowStateLadder(),
                teamLabels.map((name) => ({ id: `label-${name}`, name })),
              ),
            ],
          },
        }),
    },
    {
      name: "CreateLinearLabel",
      match: operationMatches("CreateLinearLabel"),
      respond: (call: RecordedLinearCall) => {
        const input = (call.variables as { readonly input: { readonly name: string } }).input;
        return envelope(rawIssueLabelCreatePayload(`label-created-${input.name}`, input.name));
      },
    },
    {
      name: "ResolveQuarantineProject",
      match: operationMatches("ResolveQuarantineProject"),
      respond: () => envelope({ projects: connection(options.projectNodes ?? []) }),
    },
    {
      name: "CreateQuarantinedFinding",
      match: operationMatches("CreateQuarantinedFinding"),
      respond: () =>
        envelope(
          rawIssueCreatePayload(
            rawIssue({
              identifier: "WOS-99",
              title: "[Triage] Stale delivery badge",
              url: "https://linear.app/wizmodget/issue/WOS-99",
              stateName: options.createdStateName ?? "Backlog",
              stateType: options.createdStateType ?? "backlog",
            }),
          ),
        ),
    },
  ];
  return resolveScenario(handlers);
}

const QUARANTINE_DEDUP_KEY = "gardener-drift:delivery:spec-node-anatomy-and-ontology";

function quarantineSubmission(
  overrides: Partial<QuarantinedFindingSubmission> = {},
): QuarantinedFindingSubmission {
  const provenanceRefs: readonly ProvenanceRef[] = [
    { uri: "wiki://spec-node-anatomy-and-ontology", kind: "wiki-node" },
    { uri: "linear://P-WOS-15", kind: "work-ref" },
  ];
  return {
    teamKey: "WOS",
    title: "[Economy] Stale delivery badge on spec-node-anatomy-and-ontology after Cut 1",
    descriptionMarkdown:
      "`spec-node-anatomy-and-ontology` still declares `delivery: planned` while all `tracked-by` work-refs are `Completed`.",
    dedupKey: QUARANTINE_DEDUP_KEY,
    labels: ["metabolism", "tier:economy"],
    writeScopes: ["wiki/specs/spec-node-anatomy-and-ontology.md"],
    provenanceRefs,
    ...overrides,
  };
}

interface CreateFindingInput {
  readonly teamId: string;
  readonly title: string;
  readonly description: string;
  readonly stateId: string;
  readonly labelIds: readonly string[];
  readonly projectId?: string;
}

function createFindingInput(transport: ReturnType<typeof createScriptedLinearTransport>): CreateFindingInput {
  const call = findCall(transport, operationMatches("CreateQuarantinedFinding"));
  assert.ok(call !== undefined, "expected a CreateQuarantinedFinding mutation");
  const variables = call.variables as { readonly input?: CreateFindingInput };
  assert.ok(variables.input !== undefined, "expected an `input` variable on the create mutation");
  return variables.input;
}

function receiptComment(id: string, body: string, createdAt: string): LinearReceiptComment {
  return { id, body, createdAt, updatedAt: createdAt, url: null, author: null };
}

/* ------------------------------------------------------------------------------------------- */
/* parseWorkRef                                                                                 */
/* ------------------------------------------------------------------------------------------- */

test("parseWorkRef normalizes case/whitespace and accepts issue + project identifiers", () => {
  const { adapter } = resolveScenario([]);

  assert.deepEqual(adapter.parseWorkRef("  linear://wos-12  "), {
    uri: "linear://WOS-12",
    scheme: "linear",
    externalId: "WOS-12",
    entityKind: "issue",
    teamKey: "WOS",
    number: 12,
  });
  assert.deepEqual(adapter.parseWorkRef("linear://P-wos-17"), {
    uri: "linear://P-WOS-17",
    scheme: "linear",
    externalId: "P-WOS-17",
    entityKind: "project",
    teamKey: "WOS",
    number: 17,
  });
  assert.equal(adapter.parseWorkRef("linear://WIZ-334")?.externalId, "WIZ-334");
});

test("parseWorkRef rejects malformed, non-linear, and wizwork:// identifiers", () => {
  const { adapter } = resolveScenario([]);
  const rejected = [
    "",
    "   ",
    "WOS-12",
    "linear:",
    "linear:/WOS-12",
    "linear://",
    "linear://WOS",
    "linear://WOS-",
    "linear://WOS-0",
    "linear://WOS-012",
    "linear://WOS-12/extra",
    "linear://WOS-12?x=1",
    "linear://WOS-12#frag",
    "LINEAR://WOS-12",
    "wizwork://W-17",
    "wizwork://P-WOS-17",
    "https://linear.app/wizmodget/issue/WOS-12",
  ] as const;
  const accepted = rejected.filter((uri) => adapter.parseWorkRef(uri) !== null);
  assert.deepEqual(accepted, [], "none of these URIs may parse as a linear work ref");
  assert.ok(adapter.parseWorkRef("linear://WOS-12") !== null, "sanity: a valid URI still parses");
});

/* ------------------------------------------------------------------------------------------- */
/* resolveWorkRefs                                                                              */
/* ------------------------------------------------------------------------------------------- */

test("resolveWorkRefs with empty or entirely invalid input resolves to an empty Map and dispatches nothing", async () => {
  const { adapter, transport } = resolveScenario([
    { name: "must-not-run", respond: () => envelope({ issues: connection([]), projects: connection([]) }) },
  ]);

  assert.equal((await adapter.resolveWorkRefs([])).size, 0);
  assert.equal(
    (
      await adapter.resolveWorkRefs([
        "not-a-uri",
        "wizwork://W-1",
        "linear://WOS-0",
        "linear://",
        "  ",
        "https://linear.app/wizmodget/issue/WOS-12",
      ])
    ).size,
    0,
  );
  assert.equal(transport.callCount(), 0, "no GraphQL operation may be dispatched for an empty batch");
});

test("resolveWorkRefs dedupes canonical duplicate URIs into one map entry and one request", async () => {
  const { adapter, transport } = resolveScenario([
    {
      name: "ResolveLinearIssues",
      match: operationMatches("ResolveLinearIssues"),
      respond: () => envelope({ issues: connection([rawIssue({ identifier: "WOS-12" })]) }),
    },
  ]);

  const resolved = await adapter.resolveWorkRefs([
    "linear://wos-12",
    "  linear://WOS-12  ",
    "linear://WOS-12",
  ]);

  assert.deepEqual([...resolved.keys()], ["linear://WOS-12"]);
  assert.equal(transport.callCount(), 1);
  const call = transport.calls[0];
  assert.ok(call !== undefined);
  const variables = call.variables as {
    readonly filter: { readonly or: readonly unknown[] };
    readonly first: number;
    readonly after: string | null;
  };
  assert.deepEqual(variables.filter.or, [
    { team: { key: { eq: "WOS" } }, number: { eq: 12 } },
  ]);
  assert.equal(variables.filter.or.length, 1, "duplicate URIs must not duplicate filter clauses");
  assert.equal(variables.first, 50);
  assert.equal(variables.after, null);
});

test("resolveWorkRefs batches issues and projects into separate operations and merges both entity kinds", async () => {
  const { adapter, transport } = resolveScenario([
    {
      name: "ResolveLinearIssues",
      match: operationMatches("ResolveLinearIssues"),
      respond: () =>
        envelope({
          issues: connection([
            rawIssue({ identifier: "WOS-12" }),
            rawIssue({ identifier: "WOS-13" }),
          ]),
        }),
    },
    {
      name: "ResolveLinearProjects",
      match: operationMatches("ResolveLinearProjects"),
      respond: () =>
        envelope({
          projects: connection([
            rawProject({ identifier: "P-WOS-17", name: "Cut 3", stateName: "Planned", stateType: "planned" }),
            rawProject({ identifier: "P-WOS-18", name: "Cut 4", stateName: "Paused", stateType: "paused" }),
            rawProject({ identifier: "P-WOS-19", name: "Cut 5", stateName: "Backlog", stateType: "backlog" }),
          ]),
        }),
    },
  ]);

  const resolved = await adapter.resolveWorkRefs([
    "linear://WOS-12",
    "linear://P-WOS-17",
    "linear://WOS-13",
    "linear://P-WOS-18",
    "linear://P-WOS-19",
  ]);

  assert.equal(transport.callCount(), 2, "one issue batch + one project batch");
  assert.equal(countCalls(transport, operationMatches("ResolveLinearIssues")), 1);
  assert.equal(countCalls(transport, operationMatches("ResolveLinearProjects")), 1);
  assert.deepEqual(
    [...resolved.keys()].sort(),
    ["linear://P-WOS-17", "linear://P-WOS-18", "linear://P-WOS-19", "linear://WOS-12", "linear://WOS-13"],
  );
  assert.equal(resolved.get("linear://WOS-12")?.entityKind, "issue");
  assert.equal(resolved.get("linear://P-WOS-17")?.entityKind, "project");

  // Project-status projection: planned -> unstarted, paused -> started, backlog -> backlog.
  assert.equal(resolved.get("linear://P-WOS-17")?.stateType, "unstarted");
  assert.equal(resolved.get("linear://P-WOS-18")?.stateType, "started");
  assert.equal(resolved.get("linear://P-WOS-19")?.stateType, "backlog");
  assert.equal(resolved.get("linear://P-WOS-17")?.title, "Cut 3");

  const projectCall = findCall(transport, operationMatches("ResolveLinearProjects"));
  assert.ok(projectCall !== undefined);
  // `ProjectFilter` has no `identifier` field on the live schema: the batch must be scoped by
  // lead team (deduped to one entry per distinct team key) and matched client-side.
  assert.deepEqual(projectCall.variables, {
    filter: { or: [{ leadTeam: { key: { eq: "WOS" } } }] },
    first: 50,
    after: null,
  });
});

test("resolveWorkRefs maps labels/modelTier/state/projectRef/blockedBy and drops unrequested nodes", async () => {
  const { adapter } = resolveScenario([
    {
      name: "ResolveLinearIssues",
      match: operationMatches("ResolveLinearIssues"),
      respond: () =>
        envelope({
          issues: connection([
            rawIssue({
              identifier: "WOS-12",
              title: "Implement CLI",
              description: "desc",
              stateName: "In Progress",
              stateType: "started",
              labels: ["tier:economy", "engine", "wikiwiz"],
              updatedAt: BETWEEN_LATE,
              completedAt: null,
              projectIdentifier: "P-WOS-15",
              projectName: "Cut 2",
              blockedByIdentifiers: ["WOS-3", "WOS-3", "WOS-2"],
              url: "https://linear.app/wizmodget/issue/WOS-12",
            }),
            rawIssue({ identifier: "WOS-99", title: "Not requested" }),
          ]),
        }),
    },
  ]);

  const resolved = await adapter.resolveWorkRefs(["linear://WOS-12"]);
  assert.deepEqual([...resolved.keys()], ["linear://WOS-12"], "unrequested nodes must be filtered out");
  const ref = resolved.get("linear://WOS-12");
  assert.ok(ref !== undefined);
  assert.equal(ref.uri, "linear://WOS-12");
  assert.equal(ref.scheme, "linear");
  assert.equal(ref.externalId, "WOS-12");
  assert.equal(ref.entityKind, "issue");
  assert.equal(ref.teamKey, "WOS");
  assert.equal(ref.number, 12);
  assert.equal(ref.title, "Implement CLI");
  assert.equal(ref.state, "In Progress");
  assert.equal(ref.stateType, "started");
  assert.deepEqual(ref.labels, ["tier:economy", "engine", "wikiwiz"]);
  assert.equal(ref.modelTier, "economy");
  assert.equal(ref.updatedAt, BETWEEN_LATE);
  assert.equal(ref.completedAt, null);
  assert.equal(ref.projectRef, "linear://P-WOS-15");
  assert.deepEqual(ref.blockedByRefs, ["linear://WOS-2", "linear://WOS-3"]);
  assert.equal(ref.url, "https://linear.app/wizmodget/issue/WOS-12");
});

test("resolveWorkRefs degrades unknown issue state types to `unstarted` and ignores non-`blocks` relations", async () => {
  const { adapter } = resolveScenario([
    {
      name: "ResolveLinearIssues",
      match: operationMatches("ResolveLinearIssues"),
      respond: () =>
        envelope({
          issues: connection([
            rawIssue({
              identifier: "WOS-12",
              stateName: "Weird Custom State",
              stateType: "totally-unknown",
              relations: [{ type: "related", identifier: "WOS-77" }],
              blockedByIdentifiers: ["WOS-2"],
            }),
          ]),
        }),
    },
  ]);

  const ref = (await adapter.resolveWorkRefs(["linear://WOS-12"])).get("linear://WOS-12");
  assert.ok(ref !== undefined);
  assert.equal(ref.state, "Weird Custom State");
  assert.equal(ref.stateType, "unstarted", "unknown workflow-state types must project to `unstarted`");
  assert.deepEqual(
    ref.blockedByRefs,
    ["linear://WOS-2"],
    "only inverse `blocks` relations may become blockedByRefs",
  );
  assert.equal(ref.projectRef, null);
});

test("resolveWorkRefs honors a pre-aborted signal and dispatches nothing", async () => {
  const { adapter, transport } = resolveScenario([
    { name: "must-not-run", respond: () => envelope({ issues: connection([]) }) },
  ]);
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(adapter.resolveWorkRefs(["linear://WOS-12"], { signal: controller.signal }), {
    name: "AbortError",
  });
  assert.equal(transport.callCount(), 0);
});

test("an injected transport is fully offline: no fetch/env/filesystem access during resolve", async () => {
  const trap = trapFetch();
  try {
    await withEnvVar("LINEAR_API_KEY", undefined, async () => {
      const transport = createScriptedLinearTransport({
        handlers: [
          {
            name: "ResolveLinearIssues",
            match: operationMatches("ResolveLinearIssues"),
            respond: () => envelope({ issues: connection([rawIssue({ identifier: "WOS-12" })]) }),
          },
        ],
      });
      const adapter = createLinearExecutionAdapter({
        transport,
        // A missing env file proves the adapter never eagerly resolves credentials.
        envFilePath: missingEnvFilePath(),
      });
      const resolved = await adapter.resolveWorkRefs(["linear://WOS-12"]);
      assert.equal(resolved.get("linear://WOS-12")?.title, "Issue WOS-12");
    });
    assert.equal(trap.calls.length, 0, "the offline adapter must never call fetch()");
  } finally {
    trap.restore();
  }
});

/* ------------------------------------------------------------------------------------------- */
/* listCompletedReceipts                                                                        */
/* ------------------------------------------------------------------------------------------- */

test("listCompletedReceipts enforces `(sinceIso, untilIso]` exclusivity and cold-start semantics", async () => {
  const issues = [
    completedIssue("WOS-1", SINCE),
    completedIssue("WOS-2", plusMs(SINCE, 1)),
    completedIssue("WOS-3", UNTIL),
    completedIssue("WOS-4", plusMs(UNTIL, 1)),
    rawIssue({ identifier: "WOS-5", title: "Issue WOS-5", completedAt: null }),
  ];
  const { adapter } = receiptScenario(issues);

  const bounded = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    sinceIso: SINCE,
    untilIso: UNTIL,
  });
  assert.deepEqual(
    bounded.map((receipt) => receipt.workRef.uri),
    ["linear://WOS-2", "linear://WOS-3"],
    "a record at exactly `sinceIso` is excluded; a record at exactly `untilIso` is included",
  );

  const coldStart = await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  assert.deepEqual(
    coldStart.map((receipt) => receipt.workRef.uri),
    ["linear://WOS-1", "linear://WOS-2", "linear://WOS-3"],
    "a null/absent sinceIso is a cold start with no lower bound",
  );
});

test("listCompletedReceipts builds closed `completedAt` filters and rejects invalid windows", async () => {
  const { adapter, transport } = receiptScenario([completedIssue("WOS-2", BETWEEN_EARLY)]);

  await adapter.listCompletedReceipts({ teamKey: "WOS", sinceIso: SINCE, untilIso: UNTIL, limit: 7 });
  const call = findCall(transport, operationMatches("CompletedLinearIssues"));
  assert.ok(call !== undefined);
  const variables = call.variables as {
    readonly filter: {
      readonly team: { readonly key: { readonly eq: string } };
      readonly completedAt: Readonly<Record<string, unknown>>;
    };
    readonly first: number;
  };
  assert.equal(variables.filter.team.key.eq, "WOS");
  assert.deepEqual(variables.filter.completedAt, { lte: UNTIL, gt: SINCE });
  assert.equal(
    variables.first,
    COMPLETED_ISSUES_PAGE_SIZE,
    "completed issues page at the budgeted size so the scan stays under Linear's complexity cap",
  );

  // `IssueFilter` and `ProjectFilter` are different input types: `team` is valid on the former
  // only. The live API rejects `team` on `ProjectFilter` with a 400, which previously failed the
  // entire on-demand Sweep. Projects are scoped by the teams they are accessible from.
  const projectCall = findCall(transport, operationMatches("CompletedLinearProjects"));
  assert.ok(projectCall !== undefined);
  const projectVariables = projectCall.variables as {
    readonly filter: {
      readonly accessibleTeams: {
        readonly some: { readonly key: { readonly eq: string } };
      };
      readonly completedAt: Readonly<Record<string, unknown>>;
    };
    readonly first: number;
  };
  assert.equal(projectVariables.filter.accessibleTeams.some.key.eq, "WOS");
  assert.deepEqual(projectVariables.filter.completedAt, { lte: UNTIL, gt: SINCE });
  assert.equal(
    projectVariables.first,
    10,
    "completed projects must page at 10: 50 comments per project blows Linear's 10k complexity cap",
  );
  assert.equal(
    "team" in projectVariables.filter,
    false,
    "`ProjectFilter` must never be sent an `IssueFilter`-only `team` field",
  );

  transport.reset();
  await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  const coldCall = findCall(transport, operationMatches("CompletedLinearIssues"));
  assert.ok(coldCall !== undefined);
  const coldVariables = coldCall.variables as {
    readonly filter: { readonly completedAt: Readonly<Record<string, unknown>> };
  };
  assert.deepEqual(coldVariables.filter.completedAt, { lte: UNTIL });
  assert.equal("gt" in coldVariables.filter.completedAt, false);

  const coldProjectCall = findCall(transport, operationMatches("CompletedLinearProjects"));
  assert.ok(coldProjectCall !== undefined);
  const coldProjectVariables = coldProjectCall.variables as {
    readonly filter: { readonly completedAt: Readonly<Record<string, unknown>> };
  };
  assert.deepEqual(coldProjectVariables.filter.completedAt, { lte: UNTIL });
  assert.equal("gt" in coldProjectVariables.filter.completedAt, false);

  const invalidWindows: readonly ExecutionScanWindow[] = [
    { teamKey: "", untilIso: UNTIL },
    { teamKey: "   ", untilIso: UNTIL },
    { teamKey: "WOS", untilIso: "not-an-instant" },
    { teamKey: "WOS", sinceIso: "not-an-instant", untilIso: UNTIL },
  ];
  for (const window of invalidWindows) {
    await assert.rejects(
      adapter.listCompletedReceipts(window),
      (error: unknown) => {
        assert.ok(error instanceof LinearGraphQLError);
        assert.equal(error.operation, "listCompletedReceipts");
        return true;
      },
    );
  }
});

/* ------------------------------------------------------------------------------------------- */
/* Completed-scan query shape & complexity budget (`WOS-79`)                                    */
/* ------------------------------------------------------------------------------------------- */

/** Linear's server-side default page when a connection omits `first`/`last` (e.g. `labels`). */
const LINEAR_DEFAULT_CONNECTION_SIZE = 50;

/** Points for one `COMMENT_FIELDS` selection: 5 scalars + `user { name }` + `botActor { name }`. */
const COMMENT_SELECTION_POINTS = 9;

interface ConnectionBudget {
  /** GraphQL field name of the nested connection inside a page node. */
  readonly field: string;
  /** Worst-case nodes the connection returns (`first`/`last`, or Linear's 50-node default). */
  readonly size: number;
  /** Points charged for the selection inside `nodes { ... }` of one returned node. */
  readonly nodePoints: number;
}

interface PageBudget {
  /** `first` the adapter sends for the page connection. */
  readonly pageSize: number;
  /** Points charged for the scalar/object selection of one page node. */
  readonly nodePoints: number;
  /** Nested connections embedded per page node. */
  readonly connections: readonly ConnectionBudget[];
}

/**
 * Conservative static fan-out model for one completed-scan page.
 *
 * Linear charges one point per requested field and multiplies a connection by its page size.
 * This model applies the same product without Linear's own optimisations, so it deliberately
 * over-estimates: the pre-fix projects page (`first: 50`, `comments(last: 50)`) projects to
 * `33,201` points where live Linear reported `12,505`. Anything modelled above the ceiling is
 * therefore guaranteed to be rejected live, and the `6,000`-point test budget keeps the shipped
 * pages far away from it.
 */
function estimatePagePoints(page: PageBudget): number {
  const nestedPoints = page.connections.reduce(
    (total, nested) => total + (1 + nested.size * (1 + nested.nodePoints)),
    0,
  );
  return 1 + page.pageSize * (1 + page.nodePoints + nestedPoints);
}

const LABELS_BUDGET: ConnectionBudget = {
  field: "labels",
  size: LINEAR_DEFAULT_CONNECTION_SIZE,
  nodePoints: 2, // `{ id name }`
};

const PROJECTS_PAGE_BUDGET: PageBudget = {
  pageSize: COMPLETED_PROJECTS_PAGE_SIZE,
  nodePoints: 7 + (1 + 3), // PROJECT_REF_FIELDS scalars + `status { id name type }`
  connections: [
    LABELS_BUDGET,
    {
      field: "comments",
      size: COMPLETED_PROJECT_COMMENTS_WINDOW,
      nodePoints: COMMENT_SELECTION_POINTS,
    },
  ],
};

const ISSUES_PAGE_BUDGET: PageBudget = {
  pageSize: COMPLETED_ISSUES_PAGE_SIZE,
  nodePoints: 7 + (1 + 3) + (1 + 3), // scalars + `state` + `project`
  connections: [
    LABELS_BUDGET,
    {
      field: "comments",
      size: COMPLETED_ISSUES_COMMENTS_WINDOW,
      nodePoints: COMMENT_SELECTION_POINTS,
    },
  ],
};

test("completed projects scope by `accessibleTeams.some`, never `ProjectFilter.team`", async () => {
  // Static query shape: the connection takes the shared `ProjectFilter` variable and names no
  // team-scoping field itself, so the trap can only live in the variables the adapter builds.
  assert.match(
    COMPLETED_PROJECTS_QUERY,
    /query CompletedLinearProjects\(\$filter: ProjectFilter!/,
  );
  assert.match(
    COMPLETED_PROJECTS_QUERY,
    /projects\(filter: \$filter, first: \$first, after: \$after, orderBy: updatedAt\)/,
  );
  assert.doesNotMatch(
    COMPLETED_PROJECTS_QUERY,
    /(^|[^A-Za-z])team\s*:/i,
    "`team` is an `IssueFilter`-only field; sending it to `ProjectFilter` is a live HTTP 400",
  );
  assert.doesNotMatch(
    COMPLETED_PROJECTS_QUERY,
    /leadTeam\s*:/,
    "`leadTeam` silently misses multi-team projects and must never replace `accessibleTeams`",
  );

  // Built variables: exactly the landmine fix, asserted structurally so an added/replaced filter
  // key fails here (`landmine-linear-projectfilter-accessible-teams`).
  const { adapter, transport } = receiptScenario([], []);
  await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  const projectCall = findCall(transport, operationMatches("CompletedLinearProjects"));
  assert.ok(projectCall !== undefined);
  const filter = projectCall.variables["filter"] as Record<string, unknown>;
  assert.deepEqual(Object.keys(filter).sort(), ["accessibleTeams", "completedAt"]);
  assert.deepEqual(filter["accessibleTeams"], { some: { key: { eq: "WOS" } } });
});

test("completed-scan queries pin their comment windows and page sizes", () => {
  for (const [query, window] of [
    [COMPLETED_PROJECTS_QUERY, COMPLETED_PROJECT_COMMENTS_WINDOW],
    [COMPLETED_ISSUES_QUERY, COMPLETED_ISSUES_COMMENTS_WINDOW],
  ] as const) {
    assert.ok(
      query.includes(`comments(last: ${String(window)})`),
      `the embedded comments connection must stay bounded at ${String(window)}`,
    );
    assert.doesNotMatch(
      query,
      /comments\(last:\s*50\)/,
      "the pre-fix `last: 50` window is what pushed the projects page over 10,000 points",
    );
  }
  assert.doesNotMatch(
    COMPLETED_ISSUES_QUERY,
    /inverseRelations/,
    "completed receipts never read blocking relations; re-adding them blows the issue budget",
  );
});

test("estimated worst-case completed-scan pages stay under 6,000 points", () => {
  const projectsPoints = estimatePagePoints(PROJECTS_PAGE_BUDGET);
  const issuesPoints = estimatePagePoints(ISSUES_PAGE_BUDGET);
  assert.ok(
    projectsPoints <= 6_000,
    `projects page models to ${String(projectsPoints)} points (budget 6,000)`,
  );
  assert.ok(
    issuesPoints <= 6_000,
    `issues page models to ${String(issuesPoints)} points (budget 6,000)`,
  );
  assert.equal(LINEAR_GRAPHQL_COMPLEXITY_CEILING, 10_000);
  assert.ok(
    6_000 <= LINEAR_GRAPHQL_COMPLEXITY_CEILING * 0.6,
    "the test budget must leave at least a 40% margin under Linear's hard cap",
  );
});

test("the estimator catches the pre-fix `first: 50` / `comments(last: 50)` page", () => {
  const preFix: PageBudget = {
    ...PROJECTS_PAGE_BUDGET,
    pageSize: LINEAR_DEFAULT_CONNECTION_SIZE,
    connections: PROJECTS_PAGE_BUDGET.connections.map((nested) =>
      nested.field === "comments"
        ? { ...nested, size: LINEAR_DEFAULT_CONNECTION_SIZE }
        : nested,
    ),
  };
  const preFixPoints = estimatePagePoints(preFix);
  assert.ok(
    preFixPoints > LINEAR_GRAPHQL_COMPLEXITY_CEILING,
    `pre-fix page must model above the ceiling, got ${String(preFixPoints)}`,
  );
  assert.ok(
    preFixPoints > 12_505,
    "the model must over-estimate the live 12,505-point rejection, never under-estimate it",
  );
});

test("completed-scan `first` stays budgeted even when the client requests a larger page", async () => {
  const { adapter, transport } = receiptScenario(
    [completedIssue("WOS-9", BETWEEN_EARLY)],
    [rawProject({ identifier: "P-WOS-9", completedAt: BETWEEN_EARLY })],
    { pageSize: 250 },
  );
  await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  const issueCall = findCall(transport, operationMatches("CompletedLinearIssues"));
  const projectCall = findCall(transport, operationMatches("CompletedLinearProjects"));
  assert.ok(issueCall !== undefined);
  assert.ok(projectCall !== undefined);
  assert.equal(
    (issueCall.variables as { readonly first?: number }).first,
    COMPLETED_ISSUES_PAGE_SIZE,
  );
  assert.equal(
    (projectCall.variables as { readonly first?: number }).first,
    COMPLETED_PROJECTS_PAGE_SIZE,
  );
});

test("listCompletedReceipts applies `limit` per entity class, then merges ascending", async () => {
  // `ExecutionScanWindow.limit` is documented as "cap on returned records per entity class",
  // so a single issue and a single project must survive `limit: 1` even though the combined
  // result has two receipts.
  const issues = [
    completedIssue("WOS-1", BETWEEN_EARLY),
    completedIssue("WOS-2", BETWEEN_LATE),
  ];
  const projects = [
    rawProject({ identifier: "P-WOS-1", completedAt: plusMs(BETWEEN_EARLY, 1) }),
    rawProject({ identifier: "P-WOS-2", completedAt: plusMs(BETWEEN_LATE, 1) }),
  ];
  const { adapter } = receiptScenario(issues, projects);

  const limited = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    untilIso: UNTIL,
    limit: 1,
  });
  assert.deepEqual(
    limited.map((receipt) => receipt.workRef.uri),
    ["linear://WOS-1", "linear://P-WOS-1"],
    "the earliest issue AND the earliest project survive a per-class limit of 1",
  );

  const unbounded = await adapter.listCompletedReceipts({
    teamKey: "WOS",
    untilIso: UNTIL,
    limit: 1_000,
  });
  assert.deepEqual(unbounded.map((receipt) => receipt.workRef.uri), [
    "linear://WOS-1",
    "linear://P-WOS-1",
    "linear://WOS-2",
    "linear://P-WOS-2",
  ]);
});

test("listCompletedReceipts paginates but always terminates at maxPages when hasNextPage never clears", async () => {
  const { adapter, transport } = receiptScenario([], [], { maxPages: 3 });
  transport.reset();

  const pagey = createScriptedLinearTransport({
    handlers: [
      {
        name: "endless-issues",
        match: operationMatches("CompletedLinearIssues"),
        respond: (call: RecordedLinearCall) =>
          envelope({ issues: connection([], pageInfo(true, `cursor-${call.index}`)) }),
      },
      {
        name: "endless-projects",
        match: operationMatches("CompletedLinearProjects"),
        respond: (call: RecordedLinearCall) =>
          envelope({ projects: connection([], pageInfo(true, `cursor-${call.index}`)) }),
      },
    ],
  });
  const bounded = createLinearExecutionAdapter({ transport: pagey, maxPages: 3 });

  const receipts = await bounded.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  assert.deepEqual(receipts, []);
  assert.equal(
    countCalls(pagey, operationMatches("CompletedLinearIssues")),
    3,
    "issue scan must stop after maxPages pages",
  );
  assert.equal(
    countCalls(pagey, operationMatches("CompletedLinearProjects")),
    3,
    "project scan must stop after maxPages pages",
  );

  const issueCursors = pagey.calls
    .filter(operationMatches("CompletedLinearIssues"))
    .map((call) => (call.variables as { readonly after: string | null }).after);
  assert.deepEqual(issueCursors, [null, "cursor-0", "cursor-1"], "each page must advance its cursor");
  assert.equal(new Set(issueCursors).size, issueCursors.length, "pages must not repeat the same request");
});

test("listCompletedReceipts terminates when a connection stalls its cursor or omits endCursor", async () => {
  const stalled = createScriptedLinearTransport({
    handlers: [
      {
        name: "stalled-issues",
        match: operationMatches("CompletedLinearIssues"),
        respond: () => envelope({ issues: connection([], pageInfo(true, "stuck-cursor")) }),
      },
      {
        name: "stalled-projects",
        match: operationMatches("CompletedLinearProjects"),
        respond: () => envelope({ projects: connection([], pageInfo(true, "stuck-cursor")) }),
      },
    ],
  });
  await createLinearExecutionAdapter({ transport: stalled }).listCompletedReceipts({
    teamKey: "WOS",
    untilIso: UNTIL,
  });
  assert.equal(stalled.callCount(), 4, "a non-advancing cursor must terminate after the repeat page");

  const nullCursor = createScriptedLinearTransport({
    handlers: [
      {
        name: "null-cursor-issues",
        match: operationMatches("CompletedLinearIssues"),
        respond: () => envelope({ issues: connection([], pageInfo(true, null)) }),
      },
      {
        name: "null-cursor-projects",
        match: operationMatches("CompletedLinearProjects"),
        respond: () => envelope({ projects: connection([], pageInfo(true, null)) }),
      },
    ],
  });
  await createLinearExecutionAdapter({ transport: nullCursor }).listCompletedReceipts({
    teamKey: "WOS",
    untilIso: UNTIL,
  });
  assert.equal(nullCursor.callCount(), 2, "a null endCursor must terminate after one page per scan");
});

test("listCompletedReceipts extracts the closing receipt, commit SHAs, and branches", async () => {
  const landingBody =
    "Landed `dev/wos-12-implement` onto `main` @ `de7ccb4` (`82/82` CLI tests passing).";
  const issues = [
    completedIssue("WOS-12", BETWEEN_EARLY, {
      description: "Implements the zero-dependency CLI.",
      comments: [
        { id: "c1", body: "LGTM", createdAt: plusMs(BETWEEN_EARLY, 1) },
        { id: "c2", body: landingBody, createdAt: plusMs(BETWEEN_EARLY, 2) },
        { id: "c3", body: "thanks!", createdAt: plusMs(BETWEEN_EARLY, 3) },
      ],
    }),
    completedIssue("WOS-13", BETWEEN_LATE, {
      description: "No receipt comment was posted.",
      comments: [{ id: "c4", body: "LGTM", createdAt: plusMs(BETWEEN_LATE, 1) }],
    }),
  ];
  const { adapter } = receiptScenario(issues);
  const receipts = await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });

  const withReceipt = receipts.find((receipt) => receipt.workRef.uri === "linear://WOS-12");
  assert.ok(withReceipt !== undefined);
  assert.equal(withReceipt.closingReceiptMarkdown, landingBody);
  assert.deepEqual(withReceipt.referencedCommitShas, ["de7ccb4"]);
  assert.deepEqual(withReceipt.referencedBranches, ["dev/wos-12-implement"]);
  assert.equal(withReceipt.summaryMarkdown, "Implements the zero-dependency CLI.");

  const withoutReceipt = receipts.find((receipt) => receipt.workRef.uri === "linear://WOS-13");
  assert.ok(withoutReceipt !== undefined);
  assert.equal(withoutReceipt.closingReceiptMarkdown, null);
});

test("listCompletedReceipts maps labels/modelTier/projectRef/updatedAt for issues", async () => {
  const { adapter } = receiptScenario([
    rawIssue({
      identifier: "WOS-12",
      title: "[Economy] Implement CLI",
      description: "Summary text.",
      completedAt: BETWEEN_EARLY,
      updatedAt: BETWEEN_LATE,
      labels: ["tier:frontier", "engine"],
      projectIdentifier: "P-WOS-15",
    }),
    rawIssue({
      identifier: "WOS-13",
      title: "No tier",
      completedAt: BETWEEN_LATE,
      labels: ["engine"],
    }),
  ]);
  const receipts = await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  const frontier = receipts.find((receipt) => receipt.workRef.uri === "linear://WOS-12");
  const untiered = receipts.find((receipt) => receipt.workRef.uri === "linear://WOS-13");
  assert.ok(frontier !== undefined);
  assert.ok(untiered !== undefined);

  assert.equal(frontier.entityKind, "issue");
  assert.equal(frontier.title, "[Economy] Implement CLI");
  assert.deepEqual(frontier.labels, ["tier:frontier", "engine"]);
  assert.equal(frontier.modelTier, "frontier");
  assert.equal(frontier.projectRef, "linear://P-WOS-15");
  assert.equal(frontier.updatedAt, BETWEEN_LATE);
  assert.equal(frontier.completedAt, BETWEEN_EARLY);
  assert.equal(frontier.workRef.externalId, "WOS-12");
  assert.equal(untiered.modelTier, null);
  assert.equal(untiered.projectRef, null);
});

test("listCompletedReceipts harvests completed cut-line projects as project receipts", async () => {
  const { adapter } = receiptScenario(
    [],
    [
      rawProject({
        identifier: "P-WOS-17",
        name: "Cut 3 — Execution Seam",
        description: "Ship the pluggable execution seam.",
        completedAt: BETWEEN_LATE,
        labels: ["tier:economy", "engine"],
      }),
    ],
  );
  const receipts = await adapter.listCompletedReceipts({ teamKey: "WOS", untilIso: UNTIL });
  assert.equal(receipts.length, 1);
  const project = receipts[0];
  assert.ok(project !== undefined);
  assert.equal(project.entityKind, "project");
  assert.equal(project.workRef.uri, "linear://P-WOS-17");
  assert.equal(project.title, "Cut 3 — Execution Seam");
  assert.equal(project.summaryMarkdown, "Ship the pluggable execution seam.");
  assert.equal(project.modelTier, "economy");
  assert.equal(project.projectRef, null);
  assert.equal(project.closingReceiptMarkdown, null);
  assert.equal(project.completedAt, BETWEEN_LATE);
});

/* ------------------------------------------------------------------------------------------- */
/* listEscalationThreads                                                                        */
/* ------------------------------------------------------------------------------------------- */

test("listEscalationThreads matches the marker case-insensitively and drops non-escalation comments", async () => {
  const issue = { identifier: "WOS-18", title: "[Economy] Harvester", stateName: "In Progress", stateType: "started" };
  const { adapter } = escalationScenario([
    escalationComment("esc-1", "[NEEDS FRONTIER] zstd multi-frame blocker on session logs.", BETWEEN_EARLY, issue),
    escalationComment("esc-2", "[needs frontier] lowercase marker still counts.", plusMs(BETWEEN_EARLY, 1), issue),
    escalationComment("esc-3", "Regular progress update, nothing blocked.", plusMs(BETWEEN_EARLY, 2), issue),
    escalationComment("esc-4", "[Needs Frontier] mixed-case marker.", plusMs(BETWEEN_EARLY, 3), issue),
  ]);

  const receipts = await adapter.listEscalationThreads({ teamKey: "WOS", sinceIso: SINCE, untilIso: UNTIL });
  assert.deepEqual(receipts.map((receipt) => receipt.commentId), ["esc-1", "esc-2", "esc-4"]);
  const first = receipts[0];
  assert.ok(first !== undefined);
  assert.equal(first.workRef.uri, "linear://WOS-18");
  assert.equal(first.issueTitle, "[Economy] Harvester");
  assert.equal(first.author, "Economy Worker");
  assert.equal(first.escalationMarkdown, "[NEEDS FRONTIER] zstd multi-frame blocker on session logs.");
  assert.equal(first.resolved, false);
});

test("listEscalationThreads marks a thread resolved only when the parent issue state type is completed", async () => {
  const { adapter } = escalationScenario([
    escalationComment(
      "esc-open",
      "[NEEDS FRONTIER] still blocked.",
      BETWEEN_EARLY,
      { identifier: "WOS-18", title: "Open", stateName: "In Progress", stateType: "started" },
    ),
    escalationComment(
      "esc-resolved",
      "[NEEDS FRONTIER] ruled and closed.",
      BETWEEN_LATE,
      { identifier: "WOS-19", title: "Resolved", stateName: "Done", stateType: "completed" },
    ),
  ]);
  const receipts = await adapter.listEscalationThreads({ teamKey: "WOS", untilIso: UNTIL });
  assert.equal(receipts.length, 2);
  assert.equal(receipts.find((receipt) => receipt.commentId === "esc-open")?.resolved, false);
  assert.equal(receipts.find((receipt) => receipt.commentId === "esc-resolved")?.resolved, true);
});

test("listEscalationThreads filters `createdAt` into `(since, until]`, sorts ascending, and applies the limit", async () => {
  const issue = { identifier: "WOS-18", title: "Harvester", stateName: "In Progress", stateType: "started" };
  const { adapter, transport } = escalationScenario([
    escalationComment("esc-since", "[NEEDS FRONTIER] at the exclusive lower bound.", SINCE, issue),
    escalationComment("esc-late", "[NEEDS FRONTIER] latest in window.", BETWEEN_LATE, issue),
    escalationComment("esc-until", "[NEEDS FRONTIER] at the inclusive upper bound.", UNTIL, issue),
    escalationComment("esc-early", "[NEEDS FRONTIER] earliest in window.", BETWEEN_EARLY, issue),
    escalationComment("esc-after", "[NEEDS FRONTIER] past the upper bound.", plusMs(UNTIL, 1), issue),
  ]);

  const receipts = await adapter.listEscalationThreads({
    teamKey: "WOS",
    sinceIso: SINCE,
    untilIso: UNTIL,
    limit: 2,
  });
  assert.deepEqual(receipts.map((receipt) => receipt.commentId), ["esc-early", "esc-late"]);

  const call = findCall(transport, operationMatches("LinearEscalationComments"));
  assert.ok(call !== undefined);
  const variables = call.variables as {
    readonly filter: {
      readonly issue: { readonly team: { readonly key: { readonly eq: string } } };
      readonly createdAt: Readonly<Record<string, unknown>>;
    };
  };
  assert.equal(variables.filter.issue.team.key.eq, "WOS");
  assert.deepEqual(variables.filter.createdAt, { lte: UNTIL, gt: SINCE });
});

test("listEscalationThreads honors a pre-aborted signal and dispatches nothing", async () => {
  const { adapter, transport } = escalationScenario([]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    adapter.listEscalationThreads({
      teamKey: "WOS",
      untilIso: UNTIL,
      signal: controller.signal,
    }),
    { name: "AbortError" },
  );
  assert.equal(transport.callCount(), 0);
});

/* ------------------------------------------------------------------------------------------- */
/* fileQuarantinedFinding                                                                       */
/* ------------------------------------------------------------------------------------------- */

test("fileQuarantinedFinding files into Backlog with a `[Triage] ` title and mandated labels", async () => {
  const { adapter, transport } = quarantineScenario({
    openIssueNodes: [
      rawIssue({ identifier: "WOS-50", title: "Unrelated open issue", description: "nothing to see" }),
    ],
  });

  const receipt = await adapter.fileQuarantinedFinding(quarantineSubmission());
  const input = createFindingInput(transport);

  assert.equal(receipt.created, true);
  assert.equal(receipt.stateType, "backlog");
  assert.equal(receipt.state, "Backlog");
  assert.equal(receipt.workRef.uri, "linear://WOS-99");
  assert.equal(receipt.dedupKey, QUARANTINE_DEDUP_KEY);
  assert.equal(receipt.title, "[Triage] Stale delivery badge");

  assert.equal(input.title, "[Triage] Stale delivery badge on spec-node-anatomy-and-ontology after Cut 1");
  assert.equal(input.stateId, "state-backlog", "quarantine must target the Backlog stateId, never the default state");
  assert.notEqual(input.stateId, "state-todo");
  assert.equal(input.teamId, "team-WOS");
  assert.deepEqual(input.labelIds, ["label-finding", "label-metabolism", "label-wikiwiz"]);
  assert.match(input.description, />>> Agent notes/);
  assert.ok(input.description.includes(QUARANTINE_DEDUP_KEY));
  assert.ok(input.description.includes("wiki/specs/spec-node-anatomy-and-ontology.md"));
  assert.ok(input.description.includes("wiki://spec-node-anatomy-and-ontology"));
  assert.equal(
    collectStrings(input).includes("tier:economy"),
    false,
    "self-routing tier labels must never reach the create mutation",
  );
  assert.equal(countCalls(transport, operationMatches("CreateLinearLabel")), 0, "all mandated labels already exist");
  assert.equal(countCalls(transport, operationMatches("ResolveQuarantineProject")), 0, "no projectRef was supplied");
});

test("fileQuarantinedFinding coalesces on the dedupKey in either title or description with zero mutations", async () => {
  const titleMatch = quarantineScenario({
    openIssueNodes: [
      rawIssue({
        identifier: "WOS-77",
        title: `[Triage] ${QUARANTINE_DEDUP_KEY}`,
        stateName: "Triage",
        stateType: "triage",
      }),
    ],
  });
  const triaged = await titleMatch.adapter.fileQuarantinedFinding(quarantineSubmission());
  assert.equal(triaged.created, false);
  assert.equal(triaged.stateType, "triage");
  assert.equal(triaged.state, "Triage");
  assert.equal(triaged.workRef.uri, "linear://WOS-77");
  assert.equal(titleMatch.transport.callCount(), 1, "a dedup hit must stop after the open-issue scan");
  assert.equal(countCalls(titleMatch.transport, operationMatches("CreateQuarantinedFinding")), 0);
  assert.equal(countCalls(titleMatch.transport, operationMatches("TeamQuarantineContext")), 0);

  const descriptionMatch = quarantineScenario({
    openIssueNodes: [
      rawIssue({
        identifier: "WOS-78",
        title: "Earlier gardener finding",
        description: `Filed earlier.\n\n>>> Agent notes\n\n* Dedup key: \`${QUARANTINE_DEDUP_KEY}\``,
        stateName: "Backlog",
        stateType: "backlog",
      }),
    ],
  });
  const coalesced = await descriptionMatch.adapter.fileQuarantinedFinding(quarantineSubmission());
  assert.equal(coalesced.created, false);
  assert.equal(coalesced.stateType, "backlog", "only a Triage state re-reports as `triage`");
  assert.equal(descriptionMatch.transport.callCount(), 1);
  assert.equal(countCalls(descriptionMatch.transport, operationMatches("CreateQuarantinedFinding")), 0);
});

test("fileQuarantinedFinding creates a missing mandated label and reuses its id in the create mutation", async () => {
  const { adapter, transport } = quarantineScenario({
    teamLabels: ["finding", "wikiwiz"],
  });

  const receipt = await adapter.fileQuarantinedFinding(quarantineSubmission());
  assert.equal(receipt.created, true);

  const labelCall = findCall(transport, operationMatches("CreateLinearLabel"));
  assert.ok(labelCall !== undefined, "a missing mandated label must be created");
  assert.deepEqual(labelCall.variables, { input: { name: "metabolism", teamId: "team-WOS" } });

  const input = createFindingInput(transport);
  assert.deepEqual(input.labelIds, [
    "label-finding",
    "label-created-metabolism",
    "label-wikiwiz",
  ]);
});

test("fileQuarantinedFinding throws when the team has no Backlog workflow state, without mutating", async () => {
  const { adapter, transport } = quarantineScenario({
    states: [
      { id: "state-triage", name: "Triage", type: "triage" },
      { id: "state-todo", name: "Todo", type: "unstarted" },
      { id: "state-progress", name: "In Progress", type: "started" },
      { id: "state-done", name: "Done", type: "completed" },
    ],
  });

  await assert.rejects(adapter.fileQuarantinedFinding(quarantineSubmission()), (error: unknown) => {
    assert.ok(error instanceof LinearGraphQLError);
    assert.equal(error.operation, "TeamQuarantineContext");
    assert.match(error.message, /Backlog/i);
    return true;
  });
  assert.equal(countCalls(transport, operationMatches("CreateQuarantinedFinding")), 0);
});

test("fileQuarantinedFinding refuses to report a receipt when the created issue is not in Backlog", async () => {
  const { adapter } = quarantineScenario({ createdStateName: "Todo", createdStateType: "unstarted" });

  await assert.rejects(adapter.fileQuarantinedFinding(quarantineSubmission()), (error: unknown) => {
    assert.ok(error instanceof LinearGraphQLError);
    assert.equal(error.operation, "CreateQuarantinedFinding");
    assert.match(error.message, /Backlog/i);
    return true;
  });
});

test("fileQuarantinedFinding resolves an optional projectRef and fails loudly when it cannot", async () => {
  const resolvedScenario = quarantineScenario({
    projectNodes: [{ id: "project-17", identifier: "P-WOS-17" }],
  });
  const receipt = await resolvedScenario.adapter.fileQuarantinedFinding(
    quarantineSubmission({ projectRef: "linear://P-WOS-17" }),
  );
  assert.equal(receipt.created, true);
  assert.equal(createFindingInput(resolvedScenario.transport).projectId, "project-17");

  const projectCall = findCall(resolvedScenario.transport, operationMatches("ResolveQuarantineProject"));
  assert.ok(projectCall !== undefined);
  // `ProjectFilter` cannot filter on `identifier`; the query scopes by lead team and the
  // adapter matches the canonical `P-<TEAM>-<n>` identifier client-side (case-insensitively).
  assert.deepEqual(projectCall.variables, {
    filter: { or: [{ leadTeam: { key: { eq: "WOS" } } }] },
    first: 50,
    after: null,
  });

  const missingScenario = quarantineScenario({ projectNodes: [] });
  await assert.rejects(
    missingScenario.adapter.fileQuarantinedFinding(quarantineSubmission({ projectRef: "linear://P-WOS-99" })),
    (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.equal(error.operation, "ResolveQuarantineProject");
      assert.match(error.message, /P-WOS-99/);
      return true;
    },
  );
  assert.equal(countCalls(missingScenario.transport, operationMatches("CreateQuarantinedFinding")), 0);

  const malformedScenario = quarantineScenario();
  await assert.rejects(
    malformedScenario.adapter.fileQuarantinedFinding(quarantineSubmission({ projectRef: "linear://WOS-12" })),
    (error: unknown) => {
      assert.ok(error instanceof LinearGraphQLError);
      assert.match(error.message, /project URI/i);
      return true;
    },
  );
  assert.equal(countCalls(malformedScenario.transport, operationMatches("CreateQuarantinedFinding")), 0);
});

test("fileQuarantinedFinding honors a pre-aborted signal and dispatches nothing", async () => {
  const { adapter, transport } = quarantineScenario();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    adapter.fileQuarantinedFinding(quarantineSubmission({ signal: controller.signal })),
    { name: "AbortError" },
  );
  assert.equal(transport.callCount(), 0);
});

/* ------------------------------------------------------------------------------------------- */
/* Pure text helpers                                                                            */
/* ------------------------------------------------------------------------------------------- */

test("extractCommitShas rejects hex-only words and bare all-digit noise but keeps real SHAs", () => {
  assert.deepEqual(extractCommitShas(""), []);
  assert.deepEqual(
    extractCommitShas("deadbeef added cafe 1234 bcdefa 20261127"),
    [],
    "hex-only words, sub-7 tokens, and bare all-digit runs are false positives",
  );
  assert.deepEqual(
    extractCommitShas("1234567"),
    [],
    "a bare all-digit token is rejected even at Git's short-SHA length",
  );
  assert.deepEqual(extractCommitShas("Landed @ de7ccb4"), ["de7ccb4"]);
  assert.deepEqual(extractCommitShas("DE7CCB4 de7ccb4 de7ccb4"), ["de7ccb4"], "lowercased + deduped");
  const fullSha = "4a1b2c3d".repeat(5);
  assert.equal(fullSha.length, 40);
  assert.deepEqual(extractCommitShas(`@ ${fullSha} then a748d71`), [fullSha, "a748d71"]);
  assert.deepEqual(
    extractCommitShas(` ${fullSha}4 `),
    [],
    "a 41-character hex run is not a <=40-character SHA and must not be truncated into one",
  );

  // All-digit SHAs are real: `CUT3_GIT_COMMIT_FIXTURE.shortSha` is `"5605488"`. They are only
  // accepted at Git's short (7) / full (40) length AND in explicit SHA context (code span or `@`).
  assert.deepEqual(
    extractCommitShas("`5605488`"),
    ["5605488"],
    "an all-digit short SHA quoted in a code span is a real receipt SHA",
  );
  assert.deepEqual(extractCommitShas("@5605488"), ["5605488"], "the `@<sha>` receipt idiom is explicit context");
  const allDigitFullSha = "5605488000000000000000000000000000000015";
  assert.equal(allDigitFullSha.length, 40);
  assert.deepEqual(extractCommitShas(`\`${allDigitFullSha}\``), [allDigitFullSha]);
  assert.deepEqual(
    extractCommitShas("`20261127`"),
    [],
    "an 8-digit ISO date is not a Git SHA length, even when quoted",
  );
});

test("extractBranchNames keeps feature branches and rejects scheme-less, file-tree, and extension tokens", () => {
  assert.deepEqual(extractBranchNames(""), []);
  assert.deepEqual(extractBranchNames("Landed `dev/wos-12-economy-implement-wikiwizcli-verify` onto main"), [
    "dev/wos-12-economy-implement-wikiwizcli-verify",
  ]);
  assert.deepEqual(extractBranchNames("main"), [], "a branch without `/` is not extractable");
  assert.deepEqual(extractBranchNames("packages/core/src/foo.ts"), [], "file-tree paths are not branches");
  assert.deepEqual(extractBranchNames("wiki/specs/spec-node-anatomy-and-ontology.md"), []);
  assert.deepEqual(extractBranchNames("dist/index.js and src/parser/node.ts"), []);
  assert.deepEqual(
    extractBranchNames("dev/wos-12-x then dev/wos-12-x"),
    ["dev/wos-12-x"],
    "deduped in first-appearance order",
  );
});

test("extractBranchNames rejects URL tokens instead of harvesting host/path slugs", () => {
  assert.deepEqual(
    extractBranchNames("See https://linear.app/wizmodget/issue/WOS-12 for the full thread."),
    [],
    "URLs must never be mistaken for feature branches",
  );
  assert.deepEqual(
    extractBranchNames("Receipt: https://github.com/wikiwiz/core/pull/17"),
    [],
  );
});

test("isEscalationComment matches `[NEEDS FRONTIER]` case-insensitively and nothing weaker", () => {
  assert.equal(LINEAR_ESCALATION_MARKER, "[NEEDS FRONTIER]");
  assert.equal(isEscalationComment("[NEEDS FRONTIER] blocked on zstd"), true);
  assert.equal(isEscalationComment("prefix [needs frontier] suffix"), true);
  assert.equal(isEscalationComment("[Needs Frontier] mixed case"), true);
  assert.equal(isEscalationComment("[NEEDS  FRONTIER] double space is not the marker"), false);
  assert.equal(isEscalationComment("needs frontier without brackets"), false);
  assert.equal(isEscalationComment(""), false);
});

test("buildQuarantinedFindingDescription embeds the dedupKey in a `>>> Agent notes` block", () => {
  const description = buildQuarantinedFindingDescription(quarantineSubmission());
  assert.match(description, />>> Agent notes/);
  assert.ok(description.includes(QUARANTINE_DEDUP_KEY));
  assert.ok(description.includes("`delivery: planned`"));
  assert.ok(description.includes("wiki/specs/spec-node-anatomy-and-ontology.md"));
  assert.ok(description.includes("wiki://spec-node-anatomy-and-ontology"));
  assert.ok(description.includes("linear://P-WOS-15"));

  const minimal = buildQuarantinedFindingDescription({
    teamKey: "WOS",
    title: "Minimal",
    descriptionMarkdown: "Minimal description.",
    dedupKey: "gardener-drift:minimal",
    provenanceRefs: [],
  });
  assert.match(minimal, />>> Agent notes/);
  assert.ok(minimal.includes("gardener-drift:minimal"));
  assert.ok(minimal.includes("Minimal description."));
});

test("selectClosingReceiptComment picks the latest receipt-like comment and ignores chatter", () => {
  assert.equal(selectClosingReceiptComment([]), null);
  assert.equal(
    selectClosingReceiptComment([
      receiptComment("c1", "LGTM", BETWEEN_EARLY),
      receiptComment("c2", "ack", BETWEEN_LATE),
    ]),
    null,
    "no comment reads like a closing receipt",
  );

  const selected = selectClosingReceiptComment([
    receiptComment("c1", "LGTM", BETWEEN_EARLY),
    receiptComment("c2", "Landed @ de7ccb4", plusMs(BETWEEN_EARLY, 1)),
    receiptComment("c3", "thanks!", plusMs(BETWEEN_EARLY, 2)),
  ]);
  assert.equal(selected?.id, "c2");

  const latestWins = selectClosingReceiptComment([
    receiptComment("c1", "Landed @ de7ccb4", BETWEEN_EARLY),
    receiptComment("c2", "Verified 82/82 tests passing.", BETWEEN_LATE),
  ]);
  assert.equal(latestWins?.id, "c2");
});
