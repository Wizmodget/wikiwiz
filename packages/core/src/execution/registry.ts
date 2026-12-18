/**
 * Execution Adapter Registry (`WOS-17`, `Cut 3`).
 *
 * Routes abstract `tracked-by` work-ref URIs to the pluggable adapters described in
 * `wiki/architecture/arch-federated-context-and-execution-seam.md` §3: V1 registers the
 * `linear://` adapter, and a future native WizOS tracker (`wizwork://`) registers itself into
 * the identical seam without touching consumers.
 *
 * The registry never performs I/O of its own: it only dispatches parsed URIs to registered
 * adapters. Unregistered schemes are ignored during parsing/fan-out so a workspace that
 * references a not-yet-installed tracker scheme degrades gracefully instead of failing a
 * whole `tracked-by` resolution.
 */

import { EXECUTION_SCHEMES } from "../contracts/execution.js";
import type {
  ExecutionAdapterContract,
  ExecutionWorkRef,
  FullExecutionAdapterContract,
  ResolvedExecutionWorkRef,
} from "../contracts/execution.js";
import { throwIfAborted } from "./linear-graphql-client.js";
import { LinearExecutionAdapter } from "./linear-adapter.js";
import type { LinearExecutionAdapterOptions } from "./linear-adapter.js";

/** Raised when a caller requires an adapter that is not registered. */
export class ExecutionAdapterRegistryError extends Error {
  readonly scheme: string;

  constructor(message: string, scheme: string) {
    super(message);
    this.name = "ExecutionAdapterRegistryError";
    this.scheme = scheme;
  }
}

/** `true` when the adapter implements the full Cut 3 seam (not just `parseWorkRef`). */
export function isFullExecutionAdapter(
  adapter: ExecutionAdapterContract,
): adapter is FullExecutionAdapterContract {
  const candidate = adapter as Partial<FullExecutionAdapterContract>;
  return (
    typeof candidate.resolveWorkRefs === "function" &&
    typeof candidate.listCompletedReceipts === "function" &&
    typeof candidate.listEscalationThreads === "function" &&
    typeof candidate.fileQuarantinedFinding === "function"
  );
}

/** Lowercase URI scheme of an arbitrary string (`linear://WOS-1` -> `"linear"`). */
export function executionSchemeOf(uri: string): string | null {
  if (typeof uri !== "string") {
    return null;
  }
  const separatorIndex = uri.indexOf("://");
  if (separatorIndex <= 0) {
    return null;
  }
  return uri.slice(0, separatorIndex).trim().toLowerCase();
}

/** `true` when the URI scheme is a locked, known execution scheme. */
export function isKnownExecutionScheme(scheme: string): boolean {
  return (EXECUTION_SCHEMES as readonly string[]).includes(scheme);
}

/**
 * Multi-scheme adapter registry.
 *
 * `parseWorkRef` and `resolveWorkRefs` dispatch by URI scheme; unregistered or unparseable
 * URIs yield `null`/are skipped rather than throwing, because `tracked-by` edges may legitimately
 * point at a tracker plugin that this workspace has not installed yet.
 */
export class ExecutionAdapterRegistry {
  readonly #adapters = new Map<string, ExecutionAdapterContract>();

  constructor(adapters?: readonly ExecutionAdapterContract[]) {
    for (const adapter of adapters ?? []) {
      this.register(adapter);
    }
  }

  /** Registers an adapter for its `scheme`; duplicate schemes fail loudly. */
  register(adapter: ExecutionAdapterContract): void {
    if (adapter === null || typeof adapter !== "object") {
      throw new ExecutionAdapterRegistryError(
        "Execution adapter registration requires an object adapter.",
        "<unknown>",
      );
    }
    const rawScheme = adapter.scheme;
    const scheme = typeof rawScheme === "string" ? rawScheme.trim().toLowerCase() : "";
    if (scheme.length === 0) {
      throw new ExecutionAdapterRegistryError(
        "Execution adapter registration requires a non-empty `scheme`.",
        "<empty>",
      );
    }
    if (typeof adapter.parseWorkRef !== "function") {
      throw new ExecutionAdapterRegistryError(
        `Execution adapter for \`${scheme}\` must implement \`parseWorkRef\` (\`ExecutionAdapterContract\`).`,
        scheme,
      );
    }
    if (this.#adapters.has(scheme)) {
      throw new ExecutionAdapterRegistryError(
        `An execution adapter is already registered for scheme \`${scheme}\`.`,
        scheme,
      );
    }
    this.#adapters.set(scheme, adapter);
  }

  /** Returns the adapter for `scheme`, or `undefined` when unregistered. */
  get(scheme: string): ExecutionAdapterContract | undefined {
    return this.#adapters.get(scheme.trim().toLowerCase());
  }

  /** Returns the adapter for `scheme`, throwing when unregistered. */
  require(scheme: string): ExecutionAdapterContract {
    const adapter = this.get(scheme);
    if (adapter === undefined) {
      throw new ExecutionAdapterRegistryError(
        `No execution adapter registered for scheme \`${scheme}\` (registered: ${
          this.listSchemes().join(", ") || "<none>"
        }).`,
        scheme,
      );
    }
    return adapter;
  }

  /** Registered schemes, sorted for deterministic diagnostics. */
  listSchemes(): readonly string[] {
    return [...this.#adapters.keys()].sort();
  }

  /** Parses a work-ref URI by dispatching to its scheme's adapter. */
  parseWorkRef(uri: string): ExecutionWorkRef | null {
    const scheme = executionSchemeOf(uri);
    if (scheme === null) {
      return null;
    }
    const adapter = this.#adapters.get(scheme);
    if (adapter === undefined) {
      return null;
    }
    // Scheme matching is case-insensitive; normalize the prefix so a strict adapter parser
    // (`linear://` lowercase, locked by `contracts/execution.ts`) still accepts `LINEAR://`.
    const normalizedUri = uri.replace(
      /^([A-Za-z][A-Za-z0-9+.-]*):\/\//,
      (match, prefix: string) => `${prefix.toLowerCase()}://`,
    );
    return adapter.parseWorkRef(normalizedUri);
  }

  /**
   * Fans out a batch of work-ref URIs to the full adapters that own their schemes and merges
   * the resolved maps. URIs with unregistered schemes, non-full adapters, or unparseable
   * shapes are skipped. Honors `options.signal` between adapter batches.
   */
  async resolveWorkRefs(
    uris: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<ReadonlyMap<string, ResolvedExecutionWorkRef>> {
    const grouped = new Map<string, string[]>();
    for (const uri of uris ?? []) {
      const scheme = executionSchemeOf(uri);
      if (scheme === null) continue;
      const adapter = this.#adapters.get(scheme);
      if (adapter === undefined || !isFullExecutionAdapter(adapter)) continue;
      const bucket = grouped.get(scheme);
      if (bucket === undefined) {
        grouped.set(scheme, [uri]);
      } else {
        bucket.push(uri);
      }
    }
    const merged = new Map<string, ResolvedExecutionWorkRef>();
    for (const [scheme, schemeUris] of grouped) {
      throwIfAborted(options?.signal);
      const adapter = this.#adapters.get(scheme);
      if (adapter === undefined || !isFullExecutionAdapter(adapter)) continue;
      const resolved = await adapter.resolveWorkRefs(schemeUris, options);
      for (const [uri, ref] of resolved) {
        merged.set(uri, ref);
      }
    }
    return merged;
  }
}

/** Creates a registry seeded with the supplied adapters. */
export function createExecutionAdapterRegistry(
  adapters?: readonly ExecutionAdapterContract[],
): ExecutionAdapterRegistry {
  return new ExecutionAdapterRegistry(adapters);
}

/**
 * Creates the default V1 registry with the `linear://` adapter registered.
 *
 * Pass `{ transport }` for offline use; omitted options lazily construct the live transport.
 */
export function createDefaultExecutionAdapterRegistry(
  options?: LinearExecutionAdapterOptions,
): ExecutionAdapterRegistry {
  const registry = new ExecutionAdapterRegistry();
  registry.register(new LinearExecutionAdapter(options));
  return registry;
}
