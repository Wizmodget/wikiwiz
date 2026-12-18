/**
 * DSH agent working-directory seam for tool workspace resolution (`D013`, `WOS-89`).
 *
 * `@wikiwiz/runtime` resolves a tool's workspace from the host-neutral
 * `WikiWizToolCallContext.workspacePath`. DSH instead derives it from the live agent session: in
 * DSH `0.2.2-rc.1` the value at `ctx.get("workingDirectory")` is a `WorkingDirectoryService` whose
 * `ensure(agent, signal)` asynchronously validates and restores the Session directory.
 *
 * That translation is the only DSH-specific part of workspace resolution, so it lives here while
 * every other `runtime.ts` helper is re-exported from `@wikiwiz/runtime`.
 */

import path from "node:path";

import { assertNotAborted, badRequest } from "@wikiwiz/runtime";
import type {
  DshAgentHandle,
  DshAgentWorkingDirectory,
  DshToolExecutionContext,
  DshWorkingDirectoryService,
} from "../contracts/dsh-sdk.js";

function trimmed(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Structural guard for the audited DSH `WorkingDirectoryService` instance exposed at
 * `ctx.get("workingDirectory")` in DSH `0.2.2-rc.1`. Never imports the service class so the Host
 * runtime works (and typechecks) in offline tests and bundled browser-adjacent code.
 */
function isWorkingDirectoryService(value: unknown): value is DshWorkingDirectoryService {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { ensure?: unknown }).ensure === "function"
  );
}

/**
 * Reads the agent context's working-directory value, supporting both the Cordis
 * `ctx.get("workingDirectory")` lookup and the `ctx.workingDirectory` service accessor that live
 * DSH `0.2.2-rc.1` contexts expose. Partial/unit-test mocks may implement only one, and either
 * accessor may be hostile: reading them must never throw (`ensure()` failures propagate instead).
 */
function readAgentWorkingDirectoryValue(
  agent: DshAgentHandle,
): DshAgentWorkingDirectory | undefined {
  const ctx = agent.ctx;
  let viaGet: DshAgentWorkingDirectory | undefined;
  try {
    viaGet = ctx.get("workingDirectory");
  } catch {
    viaGet = undefined;
  }
  if (viaGet !== undefined) {
    return viaGet;
  }
  try {
    return ctx.workingDirectory;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the calling agent's effective workspace directory, if its context exposes one.
 *
 * Handles the three audited shapes: a plain string mock, the `ctx.workingDirectory` sync
 * accessor, and the live `WorkingDirectoryService` (awaited `ensure(agent, signal)`). Blank,
 * non-string, or non-absolute `ensure()` results are treated as "no workspace" so the caller
 * emits the locked `BAD_REQUEST`; `ensure()` failures propagate unchanged so the Host surfaces
 * them as a tool error instead of crashing.
 */
async function resolveAgentWorkingDirectory(
  exec: DshToolExecutionContext,
): Promise<string | undefined> {
  const agent = exec.agent;
  if (agent === undefined) {
    return undefined;
  }
  const value = readAgentWorkingDirectoryValue(agent);
  if (typeof value === "string") {
    const valuePath = trimmed(value);
    return valuePath.length > 0 ? path.resolve(valuePath) : undefined;
  }
  if (!isWorkingDirectoryService(value)) {
    return undefined;
  }
  assertNotAborted(exec.signal);
  const ensured: unknown = await value.ensure(agent, exec.signal);
  assertNotAborted(exec.signal);
  if (typeof ensured !== "string") {
    return undefined;
  }
  const ensuredPath = ensured.trim();
  if (ensuredPath.length === 0 || !path.isAbsolute(ensuredPath)) {
    return undefined;
  }
  return path.resolve(ensuredPath);
}

/**
 * Resolves the workspace a model-facing tool operates on: explicit `workspace_path` override
 * first, then the calling agent's DSH `workingDirectory` (`arch-dsh-plugin-contracts` §2.1).
 *
 * In DSH `0.2.2-rc.1` that value is the live `WorkingDirectoryService`, whose `ensure(agent,
 * signal)` validates/restores the Session directory asynchronously, so this resolver is async.
 * `exec.signal` is honored before and after the await; an aborted signal throws the caller's
 * `AbortError` instead of continuing.
 */
export async function resolveToolWorkspacePath(
  exec: DshToolExecutionContext,
  override: string | undefined,
): Promise<string> {
  assertNotAborted(exec.signal);
  const overridePath = trimmed(override);
  if (overridePath.length > 0) {
    return path.resolve(overridePath);
  }
  const agentWorkingDirectory = await resolveAgentWorkingDirectory(exec);
  assertNotAborted(exec.signal);
  if (agentWorkingDirectory !== undefined) {
    return agentWorkingDirectory;
  }
  throw badRequest(
    "WikiWiz tool requires a workspace: set an explicit `workspace_path` or run inside an agent session with a working directory.",
  );
}

/**
 * Stable caller identity recorded on staged proposals for one DSH tool execution.
 *
 * DSH derives the author from the live agent handle (`agent.sessionId`, else `agent.id`), which is
 * why this is a host seam rather than a runtime concern. `@wikiwiz/runtime`'s `describeCaller`
 * takes the already-resolved identity on `WikiWizToolCallContext`.
 */
export function describeCaller(exec: DshToolExecutionContext): string | null {
  return describeDshCaller(exec);
}

/** Stable caller identity recorded on staged proposals for one DSH tool execution. */
export function describeDshCaller(exec: DshToolExecutionContext): string | null {
  const sessionId = exec.agent?.sessionId;
  if (typeof sessionId === "string" && sessionId.length > 0) {
    return `dsh-session:${sessionId}`;
  }
  const agentId = exec.agent?.id;
  if (typeof agentId === "string" && agentId.length > 0) {
    return `dsh-agent:${agentId}`;
  }
  return null;
}
