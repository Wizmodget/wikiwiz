/**
 * Injected Linear GraphQL Transport & Thin Client (`WOS-17`, `Cut 3`).
 *
 * Implements the transport seam required by
 * `wiki/architecture/arch-federated-context-and-execution-seam.md` §3 (the pluggable
 * `ExecutionAdapter` seam) and `wiki/specs/spec-context-compiler-and-metabolism.md` §2
 * Speed 1 (Daily Scheduled Task: "The Receipt & Session Harvester").
 *
 * Design invariants:
 * - **Offline-first by construction:** the adapter/registry only ever receive an injected
 *   {@link LinearGraphQLTransport}. Live HTTP transport is built lazily and resolves
 *   `LINEAR_API_KEY` (options -> `process.env` -> `~/.dsh/.env`) only at dispatch time, so
 *   `./Scripts/verify.sh` unit and adversarial tests never touch the network.
 * - **Single error type:** every GraphQL error envelope, malformed envelope, HTTP failure, or
 *   abort surfaces as a {@link LinearGraphQLError} naming the originating `operation`, so
 *   `@wikiwiz/cli` can render loud, actionable diagnostics instead of silently dropping
 *   tracked-by work-refs.
 * - **Bounded pagination:** page size and page count are clamped, never infinite.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Default Linear GraphQL endpoint. */
export const DEFAULT_LINEAR_ENDPOINT = "https://api.linear.app/graphql";

/** Default page size for cursor-paginated Linear connections. */
export const DEFAULT_LINEAR_PAGE_SIZE = 50;

/** Default upper bound on pages fetched for a single paginated scan. */
export const DEFAULT_LINEAR_MAX_PAGES = 20;

/** Hard clamp bounds mirroring Linear's own connection limits. */
export const MIN_LINEAR_PAGE_SIZE = 1;
export const MAX_LINEAR_PAGE_SIZE = 250;
export const MIN_LINEAR_MAX_PAGES = 1;
export const MAX_LINEAR_MAX_PAGES = 100;

/** Environment variable read when no explicit API key is injected. */
export const LINEAR_API_KEY_ENV = "LINEAR_API_KEY";

/** Default on-disk env file consulted after `process.env` on a live dispatch. */
export const DEFAULT_LINEAR_ENV_FILE_PATH = path.join(os.homedir(), ".dsh", ".env");

/**
 * One GraphQL operation dispatched through a {@link LinearGraphQLTransport}.
 *
 * `operation` is the human-readable operation name (e.g. `"ResolveLinearIssues"`), used by
 * fake transports to script deterministic responses and by diagnostics to name the failure.
 */
export interface LinearGraphQLRequest {
  readonly operation: string;
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * Injected GraphQL transport. Receives the parsed request and returns the **parsed JSON
 * response envelope** (`{ data?, errors? }`) exactly as Linear returns it.
 */
export interface LinearGraphQLTransport {
  execute(
    request: LinearGraphQLRequest,
    options?: { readonly signal?: AbortSignal },
  ): Promise<unknown>;
}

/** One entry of a GraphQL `errors` response array. */
export interface LinearGraphQLResponseError {
  readonly message: string;
  readonly path?: readonly (string | number)[];
  readonly extensions?: Readonly<Record<string, unknown>>;
}

/**
 * Normalized failure raised by every execution-seam component.
 *
 * `operation` is always populated; `status` when the failure came from a live HTTP response.
 */
export class LinearGraphQLError extends Error {
  readonly operation: string;
  readonly status?: number;
  readonly errors?: readonly LinearGraphQLResponseError[];

  constructor(
    message: string,
    options: {
      readonly operation: string;
      readonly status?: number;
      readonly errors?: readonly LinearGraphQLResponseError[];
      readonly cause?: unknown;
    },
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "LinearGraphQLError";
    this.operation = options.operation;
    if (options.status !== undefined) {
      this.status = options.status;
    }
    if (options.errors !== undefined) {
      this.errors = options.errors;
    }
  }
}

export interface LinearGraphQLClientOptions {
  /** Injected transport. When omitted, a lazy live `fetch` transport is constructed. */
  readonly transport?: LinearGraphQLTransport;
  /** Injected `fetch` implementation used only by the live transport. */
  readonly fetchImpl?: typeof fetch;
  /** Explicit API key; highest precedence when resolving live credentials. */
  readonly apiKey?: string;
  /** GraphQL endpoint override (defaults to {@link DEFAULT_LINEAR_ENDPOINT}). */
  readonly endpoint?: string;
  /** `~/.dsh/.env` override consulted by {@link resolveLinearApiKey}. */
  readonly envFilePath?: string;
  /** Requested page size; clamped to `[1, 250]`. */
  readonly pageSize?: number;
  /** Requested page-count cap; clamped to `[1, 100]`. */
  readonly maxPages?: number;
}

/** Thin, transport-agnostic Linear GraphQL client. */
export interface LinearGraphQLClient {
  readonly pageSize: number;
  readonly maxPages: number;
  execute<T>(
    operation: string,
    query: string,
    variables?: Readonly<Record<string, unknown>>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<T>;
}

/** Defensive record check used by every envelope/state validator. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Clamps an integer option into `[min, max]`, falling back when absent or non-finite. */
export function clampInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  const truncated = Math.trunc(value);
  if (truncated < min) return min;
  if (truncated > max) return max;
  return truncated;
}

/** Normalizes an `AbortSignal` trip into a stable `AbortError`-shaped error. */
export function abortSignalError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error("The execution-seam operation was aborted.");
  error.name = "AbortError";
  return error;
}

/** Throws {@link abortSignalError} when the supplied signal is already tripped. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortSignalError(signal);
  }
}

/** Minimal `KEY=value` parser for a dotenv-style file; returns `undefined` when absent. */
function readDotEnvValue(filePath: string, key: string): string | undefined {
  let contents: string;
  try {
    contents = fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length) : line;
    const separatorIndex = withoutExport.indexOf("=");
    if (separatorIndex <= 0) continue;
    if (withoutExport.slice(0, separatorIndex).trim() !== key) continue;
    let value = withoutExport.slice(separatorIndex + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"));
    if (quoted && value.length >= 2) {
      value = value.slice(1, -1);
    }
    return value.trim();
  }
  return undefined;
}

/**
 * Resolves the Linear API key without any network I/O.
 *
 * Precedence: explicit `options.apiKey` -> `process.env.LINEAR_API_KEY` -> explicit
 * `options.envFilePath` (when supplied by the caller). Host-neutral core never reads
 * host-specific `~/.dsh/.env` files implicitly (`D013`, `D016`). Throws {@link LinearGraphQLError}
 * when no non-empty key can be found, because live execution must fail loudly rather than issue
 * unauthenticated requests.
 */
export function resolveLinearApiKey(options?: {
  readonly apiKey?: string;
  readonly envFilePath?: string;
}): string {
  const explicit = options?.apiKey?.trim();
  if (explicit) {
    return explicit;
  }
  const fromEnvironment = process.env[LINEAR_API_KEY_ENV]?.trim();
  if (fromEnvironment) {
    return fromEnvironment;
  }
  const envFilePath = options?.envFilePath?.trim();
  if (envFilePath) {
    const fromEnvFile = readDotEnvValue(envFilePath, LINEAR_API_KEY_ENV);
    if (fromEnvFile) {
      return fromEnvFile;
    }
  }
  throw new LinearGraphQLError(
    `Live Linear execution requires ${LINEAR_API_KEY_ENV}: pass \`apiKey\` or export ${LINEAR_API_KEY_ENV}. ` +
      "Offline callers must inject a fake transport instead.",
    { operation: "resolveLinearApiKey" },
  );
}

/** Normalizes a GraphQL `errors` array into the locked {@link LinearGraphQLResponseError} shape. */
function normalizeResponseErrors(
  raw: unknown,
  operation: string,
): readonly LinearGraphQLResponseError[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  return raw.map((entry) => {
    if (!isRecord(entry)) {
      return { message: `non-object GraphQL error entry: ${JSON.stringify(entry)}` };
    }
    const message =
      typeof entry.message === "string" && entry.message.length > 0
        ? entry.message
        : `graphQL error entry without message in ${operation}`;
    const pathValue = entry.path;
    const pathSegments = Array.isArray(pathValue)
      ? (pathValue.filter(
          (segment): segment is string | number =>
            typeof segment === "string" || typeof segment === "number",
        ) as readonly (string | number)[])
      : undefined;
    const extensions = isRecord(entry.extensions) ? entry.extensions : undefined;
    return {
      message,
      ...(pathSegments === undefined ? {} : { path: pathSegments }),
      ...(extensions === undefined ? {} : { extensions }),
    };
  });
}

/** Builds the transport used when no fake transport is injected (network path only). */
export function createFetchLinearGraphQLTransport(
  options?: LinearGraphQLClientOptions,
): LinearGraphQLTransport {
  const endpoint = options?.endpoint ?? DEFAULT_LINEAR_ENDPOINT;
  return {
    async execute(request, dispatchOptions) {
      throwIfAborted(dispatchOptions?.signal);
      const apiKey = resolveLinearApiKey(options);
      const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
      if (typeof fetchImpl !== "function") {
        throw new LinearGraphQLError(
          `No fetch implementation available for live Linear transport (${request.operation}).`,
          { operation: request.operation },
        );
      }
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: apiKey,
          },
          body: JSON.stringify({ query: request.query, variables: request.variables }),
          signal: dispatchOptions?.signal,
        });
      } catch (cause) {
        if (dispatchOptions?.signal?.aborted) {
          throw abortSignalError(dispatchOptions.signal);
        }
        throw new LinearGraphQLError(
          `Linear GraphQL transport failed for ${request.operation}: ${describeCause(cause)}`,
          { operation: request.operation, cause },
        );
      }
      let bodyText: string;
      try {
        bodyText = await response.text();
      } catch (cause) {
        throw new LinearGraphQLError(
          `Unable to read Linear GraphQL response for ${request.operation}: ${describeCause(cause)}`,
          { operation: request.operation, status: response.status, cause },
        );
      }
      if (!response.ok) {
        throw new LinearGraphQLError(
          `Linear GraphQL HTTP ${String(response.status)} for ${request.operation}: ${truncate(bodyText, 500)}`,
          { operation: request.operation, status: response.status },
        );
      }
      try {
        return JSON.parse(bodyText) as unknown;
      } catch (cause) {
        throw new LinearGraphQLError(
          `Linear GraphQL returned non-JSON body for ${request.operation}: ${truncate(bodyText, 200)}`,
          { operation: request.operation, status: response.status, cause },
        );
      }
    },
  };
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  return String(cause);
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}…`;
}

/**
 * Creates a thin GraphQL client over an injected transport.
 *
 * When the raw envelope contains a non-empty `errors` array the client throws
 * {@link LinearGraphQLError}; when `data` is absent it throws as well. Both checks keep
 * downstream adapters free of envelope-shape branching.
 */
export function createLinearGraphQLClient(
  options?: LinearGraphQLClientOptions,
): LinearGraphQLClient {
  const pageSize = clampInteger(
    options?.pageSize,
    DEFAULT_LINEAR_PAGE_SIZE,
    MIN_LINEAR_PAGE_SIZE,
    MAX_LINEAR_PAGE_SIZE,
  );
  const maxPages = clampInteger(
    options?.maxPages,
    DEFAULT_LINEAR_MAX_PAGES,
    MIN_LINEAR_MAX_PAGES,
    MAX_LINEAR_MAX_PAGES,
  );
  let transport = options?.transport;
  const resolveTransport = (): LinearGraphQLTransport => {
    if (transport === undefined) {
      transport = createFetchLinearGraphQLTransport(options);
    }
    return transport;
  };

  return {
    pageSize,
    maxPages,
    async execute<T>(
      operation: string,
      query: string,
      variables?: Readonly<Record<string, unknown>>,
      executeOptions?: { readonly signal?: AbortSignal },
    ): Promise<T> {
      if (typeof operation !== "string" || operation.trim().length === 0) {
        throw new LinearGraphQLError("GraphQL operation name must be a non-empty string.", {
          operation: "<unknown>",
        });
      }
      if (typeof query !== "string" || query.trim().length === 0) {
        throw new LinearGraphQLError(`GraphQL query for ${operation} must be a non-empty string.`, {
          operation,
        });
      }
      throwIfAborted(executeOptions?.signal);
      const envelope = await resolveTransport().execute(
        { operation, query, variables: variables ?? {} },
        executeOptions,
      );
      throwIfAborted(executeOptions?.signal);
      if (!isRecord(envelope)) {
        throw new LinearGraphQLError(
          `Linear GraphQL transport for ${operation} returned a non-object envelope.`,
          { operation },
        );
      }
      const errors = normalizeResponseErrors(envelope.errors, operation);
      if (errors !== undefined) {
        throw new LinearGraphQLError(
          `Linear GraphQL ${operation} failed: ${errors.map((entry) => entry.message).join("; ")}`,
          { operation, errors },
        );
      }
      if (!("data" in envelope) || envelope.data === undefined || envelope.data === null) {
        throw new LinearGraphQLError(`Linear GraphQL ${operation} returned no \`data\` payload.`, {
          operation,
        });
      }
      return envelope.data as T;
    },
  };
}
