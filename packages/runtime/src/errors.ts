/**
 * Host-plane error contract for `wikiwiz-dsh-plugin` (`WOS-5`).
 *
 * Every failure surfaced by the four model-facing tools or the owner-authenticated
 * `/api/wikiwiz/rpc` dispatcher flows through `WikiWizHostError` so the wire envelope always
 * carries a locked `WikiWizRpcErrorCode` plus the HTTP status that maps to it. Unknown failures
 * degrade to `INTERNAL_ERROR` and never leak a stack trace across the RPC boundary.
 */

import { VaultReadError } from "@wikiwiz/core";
import type { WikiWizRpcErrorCode } from "./contracts.js";

/** HTTP status for each locked RPC error code (single source of truth). */
export const RPC_HTTP_STATUS: Readonly<Record<WikiWizRpcErrorCode, number>> = {
  BAD_REQUEST: 400,
  UNKNOWN_METHOD: 404,
  NOT_FOUND: 404,
  GOVERNANCE_VIOLATION: 403,
  CONFLICT: 409,
  VALIDATION_ERROR: 422,
  UNIMPLEMENTED: 501,
  INTERNAL_ERROR: 500,
};

/** Status used for requests the caller cancelled; the body is never observed in practice. */
export const RPC_ABORTED_HTTP_STATUS = 499;

export class WikiWizHostError extends Error {
  readonly code: WikiWizRpcErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: WikiWizRpcErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "WikiWizHostError";
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return RPC_HTTP_STATUS[this.code];
  }
}

export function badRequest(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("BAD_REQUEST", message, details);
}

export function notFound(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("NOT_FOUND", message, details);
}

export function validationError(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("VALIDATION_ERROR", message, details);
}

export function governanceViolation(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("GOVERNANCE_VIOLATION", message, details);
}

export function conflict(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("CONFLICT", message, details);
}

export function unimplemented(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("UNIMPLEMENTED", message, details);
}

export function internalError(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): WikiWizHostError {
  return new WikiWizHostError("INTERNAL_ERROR", message, details);
}

/** Canonical `AbortError` detection (DOMException, Node's `AbortSignal.reason`, or `{ name }`). */
export function isAbortError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === "AbortError";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export interface RpcErrorPayloadLike {
  readonly code: WikiWizRpcErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * Normalizes any thrown value into the locked RPC error payload + HTTP status pair.
 *
 * `VaultReadError` means the requested workspace or canonical Git ref could not be read, which
 * is a caller-visible `NOT_FOUND` (never a 500): a missing `.wikiwiz/config.yaml`, a missing
 * `wiki/` tree, or an unknown ref are all "this workspace is not readable", not "WikiWiz crashed".
 */
export function toRpcError(error: unknown): {
  readonly payload: RpcErrorPayloadLike;
  readonly status: number;
  readonly aborted: boolean;
} {
  if (error instanceof WikiWizHostError) {
    return {
      payload: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
      status: error.status,
      aborted: false,
    };
  }

  if (isAbortError(error)) {
    return {
      payload: { code: "INTERNAL_ERROR", message: "WikiWiz request was aborted by the caller." },
      status: RPC_ABORTED_HTTP_STATUS,
      aborted: true,
    };
  }

  if (error instanceof VaultReadError) {
    return {
      payload: {
        code: "NOT_FOUND",
        message: error.message,
        details: {
          vaultCode: error.code,
          workspaceRoot: error.workspaceRoot,
          ref: error.ref,
        },
      },
      status: RPC_HTTP_STATUS.NOT_FOUND,
      aborted: false,
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  return {
    payload: { code: "INTERNAL_ERROR", message },
    status: RPC_HTTP_STATUS.INTERNAL_ERROR,
    aborted: false,
  };
}
