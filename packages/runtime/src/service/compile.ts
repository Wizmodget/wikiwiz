/**
 * `context.compile` Host handler (`WOS-5`, `src/host/service/compile.ts`).
 *
 * Runs the deterministic 4-stage scope-bound compiler against the prepared snapshot and returns
 * the `ContextPack`, its pruner budget report, and any unresolved Context Miss records.
 *
 * `scopeMode` is accepted for wire symmetry with the other WikiWeb RPCs but does not narrow
 * compilation: the locked `ContextCompileRequest.scopes` are the single scoping authority for a
 * pack (an inherited `org-root` node may legitimately be pulled in through `derives-from`).
 */

import type {
  CompiledNodeEntry,
  ContextCompileRequest,
  ContextMissRecord,
  ContextPack,
} from "@wikiwiz/core";

import { measureToolPrunerBudget } from "../contracts.js";
import type {
  ContextCompileRpcParams,
  ContextCompileRpcResult,
} from "../contracts.js";
import { validationError } from "../errors.js";
import { assertNotAborted } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";

/**
 * Unresolved Context Miss receipts are a debugging aid for the Context Pack Lens, never a data
 * dump: cap the payload at the newest 20 rows.
 */
const MAX_UNRESOLVED_MISSES = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates the minimum `ContextCompileRequest` shape the compiler dereferences. */
function resolveCompileRequest(value: unknown): ContextCompileRequest {
  if (!isPlainObject(value)) {
    throw validationError("context.compile requires a `request` object.");
  }
  if (!Array.isArray(value.scopes)) {
    throw validationError("context.compile `request.scopes` must be an array of scope selectors.");
  }
  return value as unknown as ContextCompileRequest;
}

/**
 * Loads the unresolved Context Miss receipts only when the pack reported a miss.
 *
 * `WorkspaceRuntime.compile()` intentionally returns just the pack (plus the rebuild summary);
 * the telemetry sidecar is exposed through `prepare()`. That second `prepare()` reuses the
 * runtime's cached sidecar handles and is only paid on the (rare) Context Miss path.
 */
function collectUnresolvedMisses(
  runtime: WorkspaceRuntime,
  contextMiss: boolean,
  signal: AbortSignal | undefined,
): readonly ContextMissRecord[] | undefined {
  if (!contextMiss) {
    return undefined;
  }
  const prepared = runtime.prepare(signal);
  assertNotAborted(signal);
  return prepared.telemetryStore
    .listUnresolvedContextMisses(MAX_UNRESOLVED_MISSES)
    .slice(0, MAX_UNRESOLVED_MISSES);
}

function normalizeCompiledEntryProvenance(
  entry: CompiledNodeEntry,
  activeWorkspacePath: string,
): CompiledNodeEntry {
  const isLocal =
    entry.isLocal ??
    (!entry.inherited && (entry.originKind === undefined || entry.originKind === "local"));
  const owningWorkspaceId =
    entry.owningWorkspaceId ?? entry.originWorkspaceId ?? entry.workspaceId;
  const owningWorkspaceName = entry.owningWorkspaceName ?? entry.originWorkspaceName;
  const owningWorkspacePath =
    entry.owningWorkspacePath ?? (isLocal ? activeWorkspacePath : undefined);
  return {
    ...entry,
    owningWorkspaceId,
    ...(owningWorkspaceName !== undefined ? { owningWorkspaceName } : {}),
    ...(owningWorkspacePath !== undefined ? { owningWorkspacePath } : {}),
    isLocal,
  };
}

function withCrossVaultProvenance(
  pack: ContextPack,
  activeWorkspacePath: string,
): ContextPack {
  return {
    ...pack,
    entries: pack.entries.map((entry) =>
      normalizeCompiledEntryProvenance(entry, activeWorkspacePath),
    ),
    workspaceMap: pack.workspaceMap.map((entry) =>
      normalizeCompiledEntryProvenance(entry, activeWorkspacePath),
    ),
  };
}

export function compileContextRpc(
  runtime: WorkspaceRuntime,
  params: ContextCompileRpcParams,
  signal?: AbortSignal,
): ContextCompileRpcResult {
  assertNotAborted(signal);
  const request = resolveCompileRequest(params.request);

  const { pack: compiledPack } = runtime.compile(request, signal);
  assertNotAborted(signal);

  const pack = withCrossVaultProvenance(compiledPack, runtime.workspacePath);
  const prunerBudget = measureToolPrunerBudget(pack.renderedMarkdown);
  const unresolvedMisses = collectUnresolvedMisses(
    runtime,
    pack.diagnostics.contextMiss,
    signal,
  );

  assertNotAborted(signal);
  return {
    pack,
    prunerBudget,
    ...(unresolvedMisses !== undefined ? { unresolvedMisses } : {}),
  };
}
