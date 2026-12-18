/**
 * Shared, 100%-offline fakes for the `WOS-17` (`[Economy]`) adversarial execution-seam suite.
 *
 * Derived from:
 * - `packages/core/src/contracts/execution.ts` (`FullExecutionAdapterContract`, `ExecutionScanWindow`)
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §3 (pluggable `ExecutionAdapter`)
 * - `AGENTS.md` §3 Rule 4 (`[NEEDS FRONTIER]` circuit-breaker) and §6 (`[Triage]` + `finding`
 *   `Backlog` quarantine invariants)
 *
 * Every transport here is a scripted in-process function over the `LinearGraphQLTransport`
 * seam. Nothing performs network I/O: `fetch` is trappable, `process.env` is saved/restored, and
 * the `~/.dsh/.env` fallback is always overridden with a throwaway temp file so no developer
 * machine state can influence a result.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type {
  LinearGraphQLRequest,
  LinearGraphQLResponseError,
  LinearGraphQLTransport,
} from "./linear-graphql-client.js";

/* ------------------------------------------------------------------------------------------- */
/* Scripted transport                                                                           */
/* ------------------------------------------------------------------------------------------- */

/** One recorded `transport.execute` invocation (the raw `LinearGraphQLRequest` plus signal). */
export interface RecordedLinearCall {
  readonly index: number;
  readonly operation: string;
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal | undefined;
}

export type LinearRequestPredicate = (call: RecordedLinearCall) => boolean;

export interface ScriptedLinearHandler {
  /** Diagnostic label surfaced in "no handler matched" failures. */
  readonly name: string;
  /** Matcher; omitted means "match any request that reached this handler". */
  readonly match?: LinearRequestPredicate;
  /** Returns the **parsed JSON envelope** (`{ data }` / `{ errors }`), never a `Response`. */
  readonly respond: (call: RecordedLinearCall) => unknown;
  /** Optional one-shot/multi-shot cap; when exhausted the next handler is considered. */
  readonly times?: number;
}

export interface ScriptedLinearTransportOptions {
  readonly handlers: readonly ScriptedLinearHandler[];
  /**
   * Hard call budget used as an infinite-pagination tripwire. Real adapters make a bounded
   * number of calls; a runaway page loop must fail the test loudly instead of hanging the suite.
   */
  readonly budget?: number;
}

/**
 * Deterministic `LinearGraphQLTransport` double: records every call and dispatches to the first
 * matching handler. Throws (never silently returns `{ data: undefined }`) when no handler matches
 * or the call budget is exceeded, so an unexpected request shape is always a loud failure.
 */
export class ScriptedLinearTransport implements LinearGraphQLTransport {
  readonly #handlers: readonly ScriptedLinearHandler[];
  readonly #budget: number;
  readonly #calls: RecordedLinearCall[] = [];
  readonly #uses = new Map<number, number>();

  constructor(options: ScriptedLinearTransportOptions) {
    this.#handlers = options.handlers;
    this.#budget = options.budget ?? 40;
  }

  get calls(): readonly RecordedLinearCall[] {
    return this.#calls;
  }

  callCount(): number {
    return this.#calls.length;
  }

  operations(): readonly string[] {
    return this.#calls.map((call) => call.operation);
  }

  reset(): void {
    this.#calls.length = 0;
    this.#uses.clear();
  }

  async execute(
    request: LinearGraphQLRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<unknown> {
    const call: RecordedLinearCall = Object.freeze({
      index: this.#calls.length,
      operation: request.operation,
      query: request.query,
      variables: request.variables,
      signal: options?.signal,
    });
    this.#calls.push(call);

    if (this.#calls.length > this.#budget) {
      throw new Error(
        `ScriptedLinearTransport call budget (${this.#budget}) exceeded — the adapter under test ` +
          `is likely paginating without terminating. Operations: ${this.operations().join(", ")}`,
      );
    }

    const handlerIndex = this.#handlers.findIndex((handler, index) => {
      const limit = handler.times ?? Number.POSITIVE_INFINITY;
      if ((this.#uses.get(index) ?? 0) >= limit) {
        return false;
      }
      return handler.match === undefined || handler.match(call);
    });

    if (handlerIndex < 0) {
      throw new Error(
        `ScriptedLinearTransport has no handler for operation "${call.operation}".\n` +
          `Recorded: ${JSON.stringify(
            this.#calls.map((entry) => ({
              operation: entry.operation,
              query: entry.query.slice(0, 160),
            })),
            null,
            2,
          )}`,
      );
    }

    const handler = this.#handlers[handlerIndex];
    assert.ok(handler !== undefined);
    this.#uses.set(handlerIndex, (this.#uses.get(handlerIndex) ?? 0) + 1);
    return handler.respond(call);
  }
}

export function createScriptedLinearTransport(
  options: ScriptedLinearTransportOptions,
): ScriptedLinearTransport {
  return new ScriptedLinearTransport(options);
}

/** Handler helper: always respond with the same static envelope. */
export function respondWith(envelope: unknown): (call: RecordedLinearCall) => unknown {
  return () => envelope;
}

export function operationMatches(fragment: string): LinearRequestPredicate {
  const needle = fragment.toLowerCase();
  return (call) => call.operation.toLowerCase().includes(needle);
}

export function queryMatches(pattern: RegExp): LinearRequestPredicate {
  return (call) => pattern.test(call.query);
}

/** Recursively collects every string inside a variables payload. */
export function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out);
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectStrings(item, out);
    }
  }
  return out;
}

export function variablesContainString(needle: string): LinearRequestPredicate {
  return (call) => collectStrings(call.variables).includes(needle);
}

export function findCall(
  transport: ScriptedLinearTransport,
  predicate: LinearRequestPredicate,
): RecordedLinearCall | undefined {
  return transport.calls.find(predicate);
}

export function countCalls(
  transport: ScriptedLinearTransport,
  predicate: LinearRequestPredicate,
): number {
  return transport.calls.filter(predicate).length;
}

/* ------------------------------------------------------------------------------------------- */
/* GraphQL envelope / response builders                                                          */
/* ------------------------------------------------------------------------------------------- */

export interface PageInfo {
  readonly hasNextPage: boolean;
  readonly hasPreviousPage?: boolean;
  readonly startCursor?: string | null;
  readonly endCursor?: string | null;
}

export function pageInfo(
  hasNextPage: boolean,
  endCursor: string | null = null,
): PageInfo {
  return { hasNextPage, hasPreviousPage: false, startCursor: null, endCursor };
}

export interface Connection<T> {
  readonly nodes: readonly T[];
  readonly pageInfo: PageInfo;
}

export function connection<T>(
  nodes: readonly T[],
  info: PageInfo = pageInfo(false, null),
): Connection<T> {
  return { nodes, pageInfo: info };
}

/** Wraps a `data` payload in the parsed Linear JSON envelope the client expects. */
export function envelope(data: Readonly<Record<string, unknown>>): {
  readonly data: Readonly<Record<string, unknown>>;
} {
  return { data };
}

/** GraphQL error envelope (non-empty `errors` array). */
export function errorsEnvelope(
  ...messages: readonly string[]
): { readonly errors: readonly LinearGraphQLResponseError[] } {
  const errors = messages.map((message) => ({ message, path: ["query"], extensions: {} }));
  return { errors };
}

/** Convenience for the common "issues scan" response, with an empty project connection. */
export function issuesEnvelope(
  nodes: readonly Readonly<Record<string, unknown>>[],
  info: PageInfo = pageInfo(false, null),
): { readonly data: Readonly<Record<string, unknown>> } {
  return envelope({ issues: connection(nodes, info), projects: connection([], pageInfo(false, null)) });
}

/** Convenience for the common "projects scan" response, with an empty issue connection. */
export function projectsEnvelope(
  nodes: readonly Readonly<Record<string, unknown>>[],
  info: PageInfo = pageInfo(false, null),
): { readonly data: Readonly<Record<string, unknown>> } {
  return envelope({ projects: connection(nodes, info), issues: connection([], pageInfo(false, null)) });
}

/* ------------------------------------------------------------------------------------------- */
/* Raw Linear-shaped node builders                                                               */
/* ------------------------------------------------------------------------------------------- */

export interface RawCommentInput {
  readonly id: string;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly authorName?: string | null;
  readonly url?: string;
  /** Parent-issue linkage, for team-level comment scans that walk `comment.issue`. */
  readonly issue?: RawIssueInput;
}

export interface RawRelationInput {
  readonly type: string;
  readonly identifier: string;
  readonly id?: string;
}

export interface RawIssueInput {
  readonly identifier: string;
  readonly id?: string;
  readonly title?: string;
  readonly description?: string;
  readonly stateName?: string;
  readonly stateType?: string;
  readonly labels?: readonly string[];
  readonly updatedAt?: string;
  readonly completedAt?: string | null;
  /** Parent cut-line project identifier, e.g. `"P-WOS-17"`. */
  readonly projectIdentifier?: string | null;
  readonly projectName?: string;
  /** Issues this issue **blocks**; exposed through Linear's `inverseRelations` with type `blocks`. */
  readonly blockedByIdentifiers?: readonly string[];
  /** Issues this issue blocks, exposed through `relations`. */
  readonly blocksIdentifiers?: readonly string[];
  /** Raw extra relations, merged after `blocksIdentifiers`. */
  readonly relations?: readonly RawRelationInput[];
  readonly comments?: readonly RawCommentInput[];
  readonly url?: string;
  readonly teamKey?: string;
}

export interface RawProjectInput {
  readonly identifier?: string;
  readonly id?: string;
  readonly name?: string;
  readonly description?: string;
  readonly summary?: string;
  readonly stateName?: string;
  readonly stateType?: string;
  readonly labels?: readonly string[];
  readonly updatedAt?: string;
  readonly completedAt?: string | null;
  readonly url?: string;
  readonly comments?: readonly RawCommentInput[];
}

function relationNode(relation: RawRelationInput): Record<string, unknown> {
  const identifier = relation.identifier;
  const target = {
    id: relation.id ?? `issue-${identifier}`,
    identifier,
    title: `Related ${identifier}`,
  };
  return {
    id: `relation-${relation.type}-${identifier}`,
    type: relation.type,
    // Linear selects `relatedIssue`/`issue` depending on the relation direction; emit both so the
    // fixture is robust to either selection without weakening any assertion.
    issue: target,
    relatedIssue: target,
  };
}

function commentNode(comment: RawCommentInput): Record<string, unknown> {
  const author = comment.authorName ?? null;
  return {
    id: comment.id,
    body: comment.body,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt ?? comment.createdAt,
    url: comment.url ?? null,
    // The adapter reads `author { name }`; `user` is emitted too so a rename cannot silently
    // turn every escalation receipt author into `null`.
    user: author === null ? null : { id: `user-${author}`, name: author, displayName: author },
    author: author === null ? null : { name: author },
    ...(comment.issue !== undefined
      ? {
          issue: issueSummaryNode({
            identifier: comment.issue.identifier,
            ...(comment.issue.id !== undefined ? { id: comment.issue.id } : {}),
            ...(comment.issue.title !== undefined ? { title: comment.issue.title } : {}),
            ...(comment.issue.stateName !== undefined
              ? { stateName: comment.issue.stateName }
              : {}),
            ...(comment.issue.stateType !== undefined
              ? { stateType: comment.issue.stateType }
              : {}),
            ...(comment.issue.url !== undefined ? { url: comment.issue.url } : {}),
          }),
        }
      : {}),
  };
}

/** Raw Linear comment node (`comments { nodes { ... } }`). */
export function rawComment(comment: RawCommentInput): Record<string, unknown> {
  return commentNode(comment);
}

function stateNode(name: string, type: string): Record<string, unknown> {
  return { id: `state-${type}-${name.toLowerCase().replaceAll(/\s+/g, "-")}`, name, type };
}

function labelsConnection(names: readonly string[]): Record<string, unknown> {
  return {
    nodes: names.map((name) => ({ id: `label-${name}`, name })),
  };
}

function commentsConnection(
  comments: readonly RawCommentInput[] | undefined,
): Record<string, unknown> {
  const nodes = (comments ?? []).map(commentNode);
  return { nodes, commentCount: nodes.length };
}

/** Project linkage node as selected by a Linear issue query (`project { ... }`). */
function projectLinkNode(
  identifier: string | null | undefined,
  name: string | undefined,
): Record<string, unknown> | null {
  if (identifier === null || identifier === undefined) {
    return null;
  }
  return {
    id: `project-${identifier}`,
    identifier,
    name: name ?? `Project ${identifier}`,
    slugId: identifier.toLowerCase(),
    url: `https://linear.app/wizmodget/project/${identifier.toLowerCase()}`,
  };
}

/** Compact issue node used when a comment carries its parent issue. */
function issueSummaryNode(input: RawIssueInput): Record<string, unknown> {
  return {
    id: input.id ?? `issue-${input.identifier}`,
    identifier: input.identifier,
    title: input.title ?? `Issue ${input.identifier}`,
    state: stateNode(input.stateName ?? "Todo", input.stateType ?? "unstarted"),
    url: input.url ?? `https://linear.app/wizmodget/issue/${input.identifier}`,
  };
}

/** Builds a raw Linear issue node (GraphQL JSON shape) with every field a reader may select. */
export function rawIssue(input: RawIssueInput): Record<string, unknown> {
  const completedAt = input.completedAt ?? null;
  const relations = (input.relations ?? []).map(relationNode);
  const blocks = (input.blocksIdentifiers ?? []).map((identifier) =>
    relationNode({ type: "blocks", identifier }),
  );
  const blockedBy = (input.blockedByIdentifiers ?? []).map((identifier) =>
    relationNode({ type: "blocks", identifier }),
  );
  return {
    id: input.id ?? `issue-${input.identifier}`,
    identifier: input.identifier,
    title: input.title ?? `Issue ${input.identifier}`,
    description: input.description ?? "",
    url: input.url ?? `https://linear.app/wizmodget/issue/${input.identifier}`,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: input.updatedAt ?? completedAt ?? "2026-11-20T00:00:00.000Z",
    completedAt,
    state: stateNode(
      input.stateName ?? (completedAt === null ? "In Progress" : "Done"),
      input.stateType ?? (completedAt === null ? "started" : "completed"),
    ),
    labels: labelsConnection(input.labels ?? []),
    project: projectLinkNode(input.projectIdentifier, input.projectName),
    team: { id: `team-${input.teamKey ?? "WOS"}`, key: input.teamKey ?? "WOS" },
    relations: { nodes: [...relations, ...blocks] },
    // Linear exposes "which issues block me" through inverse relations of type `blocks`.
    inverseRelations: { nodes: blockedBy },
    comments: commentsConnection(input.comments),
  };
}

/** Builds a raw Linear project node (GraphQL JSON shape) with every field a reader may select. */
export function rawProject(input: RawProjectInput = {}): Record<string, unknown> {
  const identifier = input.identifier ?? "P-WOS-17";
  const completedAt = input.completedAt ?? null;
  return {
    id: input.id ?? `project-${identifier}`,
    identifier,
    slugId: identifier.toLowerCase(),
    name: input.name ?? `Project ${identifier}`,
    description: input.description ?? input.summary ?? `Summary for ${identifier}`,
    summary: input.summary ?? input.description ?? `Summary for ${identifier}`,
    url: input.url ?? `https://linear.app/wizmodget/project/${identifier.toLowerCase()}`,
    updatedAt: input.updatedAt ?? completedAt ?? "2026-11-20T00:00:00.000Z",
    completedAt,
    state: stateNode(
      input.stateName ?? (completedAt === null ? "In Progress" : "Completed"),
      input.stateType ?? (completedAt === null ? "started" : "completed"),
    ),
    labels: labelsConnection(input.labels ?? []),
    comments: commentsConnection(input.comments),
  };
}

/** Raw workflow-state node (`team { states { nodes } }`). */
export function rawWorkflowState(
  id: string,
  name: string,
  type: string,
  position = 0,
): Record<string, unknown> {
  return { id, name, type, position };
}

/** Team node carrying workflow states and optional labels, as consumed by quarantine filing. */
export function rawTeam(
  teamKey: string,
  states: readonly Record<string, unknown>[],
  labels: readonly { readonly id: string; readonly name: string }[] = [],
): Record<string, unknown> {
  return {
    id: `team-${teamKey}`,
    key: teamKey,
    name: `Team ${teamKey}`,
    states: { nodes: states },
    labels: { nodes: labels },
  };
}

/** A realistic ordered workflow-state ladder including a non-default `backlog` state. */
export function rawWorkflowStateLadder(): readonly Record<string, unknown>[] {
  return [
    rawWorkflowState("state-triage", "Triage", "triage", 0),
    rawWorkflowState("state-backlog", "Backlog", "backlog", 1),
    rawWorkflowState("state-todo", "Todo", "unstarted", 2),
    rawWorkflowState("state-progress", "In Progress", "started", 3),
    rawWorkflowState("state-done", "Done", "completed", 4),
  ];
}

/** `issueCreate` mutation payload. */
export function rawIssueCreatePayload(
  issue: Readonly<Record<string, unknown>>,
  success = true,
): Record<string, unknown> {
  return { issueCreate: { success, issue } };
}

/** `issueLabelCreate` mutation payload, as consumed when a mandated label is missing. */
export function rawIssueLabelCreatePayload(
  id: string,
  name: string,
  success = true,
): Record<string, unknown> {
  return { issueLabelCreate: { success, issueLabel: { id, name } } };
}

/* ------------------------------------------------------------------------------------------- */
/* Offline environment guards                                                                   */
/* ------------------------------------------------------------------------------------------- */

export interface FetchTrap {
  readonly calls: readonly (readonly unknown[])[];
  restore(): void;
}

/** Replaces `globalThis.fetch` with a throwing spy; the returned trap must be restored. */
export function trapFetch(): FetchTrap {
  const original = globalThis.fetch;
  const calls: unknown[][] = [];
  globalThis.fetch = ((...args: Parameters<typeof fetch>): Promise<Response> => {
    calls.push(args);
    throw new Error(
      "Network access is forbidden in the WOS-17 offline suite: unexpected fetch() invocation.",
    );
  }) as typeof fetch;
  let restored = false;
  return {
    calls,
    restore(): void {
      if (restored) {
        return;
      }
      restored = true;
      globalThis.fetch = original;
    },
  };
}

/** Saves/restores one `process.env` entry around a synchronous assertion block. */
export function withEnvVar<T>(name: string, value: string | undefined, run: () => T): T {
  const existed = Object.prototype.hasOwnProperty.call(process.env, name);
  const previous = process.env[name];
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
  try {
    return run();
  } finally {
    if (existed && previous !== undefined) {
      process.env[name] = previous;
    } else {
      delete process.env[name];
    }
  }
}

export interface TempEnvFile {
  readonly filePath: string;
  cleanup(): void;
}

/** Writes a throwaway `.env` file under the OS temp dir (regex-shaped `LINEAR_API_KEY` lines). */
export function createTempEnvFile(contents: string): TempEnvFile {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wos17-adversarial-"));
  const filePath = path.join(directory, ".env");
  fs.writeFileSync(filePath, contents, "utf8");
  return {
    filePath,
    cleanup(): void {
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** A path guaranteed not to exist, used to pin API-key resolution to an explicit miss. */
export function missingEnvFilePath(): string {
  return path.join(os.tmpdir(), "wos17-adversarial-definitely-missing", ".env");
}

export interface RecordedFetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

export interface RecordingFetchOptions {
  /** Status code to report (defaults to `200`). */
  readonly status?: number;
  /** Parsed JSON body reported by `response.json()`. */
  readonly body: unknown;
}

export interface RecordingFetch {
  readonly fetchImpl: typeof fetch;
  readonly calls: readonly RecordedFetchCall[];
}

/** Builds a `typeof fetch` double that never touches the network and records its invocations. */
export function createRecordingFetch(options: RecordingFetchOptions): RecordingFetch {
  const calls: RecordedFetchCall[] = [];
  const status = options.status ?? 200;
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: `status-${status}`,
      url,
      json: async () => options.body,
      text: async () => JSON.stringify(options.body),
    } as Response;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** True when `error` is shaped like a DOM/Node abort error (`name === "AbortError"`). */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return JSON.stringify(error);
}
