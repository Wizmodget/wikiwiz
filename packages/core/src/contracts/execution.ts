/**
 * Pluggable Execution Seam (`ExecutionAdapter`) Contracts — `WOS-16` (`Cut 3`).
 *
 * Derived from:
 * - `wiki/architecture/arch-federated-context-and-execution-seam.md` §3
 * - `wiki/specs/spec-context-compiler-and-metabolism.md` §2
 * - `AGENTS.md` §3, §4, §6 (Quarantined `[Triage]` + `finding` `Backlog` escalation)
 *
 * Keeps WikiWiz decoupled from transient task-queue state: V1 bundles the Linear
 * adapter (`linear://WOS-12`, `linear://P-WOS-17`), while additional tracker schemes
 * (`wizwork://`, `github://`, `jira://`, `custom://`) slot into the identical
 * `FullExecutionAdapterContract` seam.
 */

import type { ModelTier } from "./ontology.js";
import type { ProvenanceRef } from "./proposals.js";

export const EXECUTION_SCHEMES = ["linear", "wizwork", "github", "jira", "custom"] as const;
export type KnownExecutionScheme = (typeof EXECUTION_SCHEMES)[number];

/**
 * Common companion tracker URI schemes accepted offline without requiring a live API adapter
 * (`D016`, `bet-planner-agnostic-execution-and-onboarding`).
 */
export const COMPANION_TRACKER_SCHEMES = [
  "linear",
  "github",
  "jira",
  "notion",
  "clickup",
  "wizwork",
  "https",
] as const;
export type CompanionTrackerScheme = (typeof COMPANION_TRACKER_SCHEMES)[number];

export const EXECUTION_ENTITY_KINDS = ["issue", "project"] as const;
export type ExecutionEntityKind = (typeof EXECUTION_ENTITY_KINDS)[number];

export const EXECUTION_STATE_TYPES = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
] as const;

export type ExecutionStateType = (typeof EXECUTION_STATE_TYPES)[number];

export function isExecutionEntityKind(value: string): value is ExecutionEntityKind {
  return (EXECUTION_ENTITY_KINDS as readonly string[]).includes(value);
}

export function isExecutionStateType(value: string): value is ExecutionStateType {
  return (EXECUTION_STATE_TYPES as readonly string[]).includes(value);
}

/**
 * Pluggable Execution Seam reference (`linear://` bundled in V1; `wizwork://`,
 * `github://`, `jira://`, and `custom://` recognized in `EXECUTION_SCHEMES`).
 * Backwards-compatible superset of the Cut 1 `ExecutionWorkRef` contract.
 */
export interface ExecutionWorkRef {
  /** Normalized canonical URI, e.g. `"linear://WOS-12"` or `"linear://P-WOS-17"`. */
  readonly uri: string;
  /** Lowercase URI scheme, e.g. `"linear"` or `"wizwork"`. */
  readonly scheme: string;
  /** Canonical tracker identifier, e.g. `"WOS-12"` or `"P-WOS-17"`. */
  readonly externalId: string;
  /** Parsed entity kind (`"issue"` vs `"project"` when determinable from the identifier). */
  readonly entityKind?: ExecutionEntityKind;
  /** Uppercase tracker team key, e.g. `"WOS"` or `"WIZ"`. */
  readonly teamKey?: string;
  /** Positive integer sequence number within the team/project namespace. */
  readonly number?: number;
  readonly title?: string;
  readonly state?: string;
  readonly stateType?: ExecutionStateType;
  readonly modelTier?: ModelTier;
  readonly writeScopes?: readonly string[];
  readonly url?: string;
}

/**
 * Live tracker state resolved via `FullExecutionAdapterContract.resolveWorkRefs`
 * for Lineage Radar overlays and Weekly Gardener `delivery`-drift audits.
 */
export interface ResolvedExecutionWorkRef extends ExecutionWorkRef {
  readonly entityKind: ExecutionEntityKind;
  readonly title: string;
  readonly state: string;
  readonly stateType: ExecutionStateType;
  readonly labels: readonly string[];
  readonly updatedAt: string;
  readonly completedAt: string | null;
  /** Parent cut-line project URI (e.g. `"linear://P-WOS-17"`), if attached. */
  readonly projectRef: string | null;
  /** Upstream blocking issue URIs (`blockedBy` DAG edges). */
  readonly blockedByRefs: readonly string[];
}

/**
 * Bounded time window for incremental receipt and escalation harvesting.
 */
export interface ExecutionScanWindow {
  /** Tracker team key to scan (e.g. `"WOS"` or `"WIZ"`). */
  readonly teamKey: string;
  /** Exclusive ISO-8601 lower bound from the prior run's watermark (`null`/`undefined` on cold start). */
  readonly sinceIso?: string | null;
  /** Inclusive ISO-8601 upper bound for this run. */
  readonly untilIso: string;
  /** Optional cap on returned records per entity class (adapter clamps to safe pagination bounds). */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/**
 * Immutable historical receipt harvested from a newly `Done` issue or `Completed` cut-line project
 * (`arch-federated-context-and-execution-seam` §3, `spec-context-compiler-and-metabolism` §2 Speed 1).
 */
export interface CompletedWorkReceipt {
  readonly workRef: ExecutionWorkRef;
  readonly entityKind: ExecutionEntityKind;
  readonly title: string;
  /** Issue description or project summary Markdown. */
  readonly summaryMarkdown: string;
  /** Closing verification comment body on `Done` issues, or `null` when none was posted. */
  readonly closingReceiptMarkdown: string | null;
  /** Short or full Git commit SHAs extracted from the closing receipt / issue body. */
  readonly referencedCommitShas: readonly string[];
  /** Feature branch names (e.g. `"dev/wos-12-..."`) extracted from receipt metadata. */
  readonly referencedBranches: readonly string[];
  readonly labels: readonly string[];
  readonly modelTier: ModelTier | null;
  readonly projectRef: string | null;
  readonly completedAt: string;
  readonly updatedAt: string;
  readonly url?: string;
}

/**
 * `[NEEDS FRONTIER]` circuit-breaker escalation thread harvested from tracker comments
 * (`AGENTS.md` §3 Rule 4, `spec-context-compiler-and-metabolism` §2 Speed 1).
 */
export interface EscalationThreadReceipt {
  readonly workRef: ExecutionWorkRef;
  readonly issueTitle: string;
  readonly commentId: string;
  readonly author: string | null;
  /** Full Markdown body of the `[NEEDS FRONTIER]` comment. */
  readonly escalationMarkdown: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** `true` if the parent issue has subsequently transitioned to `completed`. */
  readonly resolved: boolean;
  readonly url?: string;
}

/**
 * Quarantined defect/drift finding filed by the Weekly `Frontier` Gardener (`AGENTS.md` §6).
 *
 * Hard governance invariants enforced by every `FullExecutionAdapterContract`:
 * 1. Filed exclusively in **`Backlog`** (`stateType: "backlog"`), never `Todo` or `In Progress`.
 * 2. Title always prefixed **`[Triage] `** — never self-routed as `[Economy]` or `[Frontier]`.
 * 3. Labels always include `"finding"` and `"wikiwiz"`, and strictly exclude `"tier:economy"` / `"tier:frontier"`.
 * 4. Open tracker issues are checked for `dedupKey` before creation so repeated gardener runs coalesce idempotently.
 */
export interface QuarantinedFindingSubmission {
  readonly teamKey: string;
  readonly title: string;
  readonly descriptionMarkdown: string;
  /** Stable deterministic deduplication token embedded in `Agent notes` and checked against open issues. */
  readonly dedupKey: string;
  readonly labels?: readonly string[];
  /** Optional parent cut-line project URI (e.g. `"linear://P-WOS-17"`). */
  readonly projectRef?: string;
  /** Advisory workspace-relative write scopes included in the filed `Agent notes` block. */
  readonly writeScopes?: readonly string[];
  readonly provenanceRefs: readonly ProvenanceRef[];
  readonly signal?: AbortSignal;
}

export interface QuarantinedFindingReceipt {
  readonly workRef: ExecutionWorkRef;
  /** `true` when a new `Backlog` issue was created; `false` when coalesced onto an existing open `[Triage]` issue. */
  readonly created: boolean;
  readonly state: string;
  readonly stateType: "backlog" | "triage";
  readonly title: string;
  readonly dedupKey: string;
  readonly url?: string;
}

/**
 * Minimal synchronous URI parser contract locked in Cut 1 (`proposals.ts`).
 */
export interface ExecutionAdapterContract {
  readonly scheme: string;
  parseWorkRef(uri: string): ExecutionWorkRef | null;
}

/**
 * Full Cut 3 Execution Seam adapter contract (`linear://` in V1, `wizwork://` future).
 */
export interface FullExecutionAdapterContract extends ExecutionAdapterContract {
  resolveWorkRefs(
    uris: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<ReadonlyMap<string, ResolvedExecutionWorkRef>>;

  listCompletedReceipts(
    window: ExecutionScanWindow,
  ): Promise<readonly CompletedWorkReceipt[]>;

  listEscalationThreads(
    window: ExecutionScanWindow,
  ): Promise<readonly EscalationThreadReceipt[]>;

  fileQuarantinedFinding(
    submission: QuarantinedFindingSubmission,
  ): Promise<QuarantinedFindingReceipt>;
}

/**
 * Canonical `linear://` identifier pattern:
 * - Issue: `linear://WOS-12` or `linear://WIZ-334` -> `entityKind: "issue"`, `externalId: "WOS-12"`
 * - Project: `linear://P-WOS-17` or `linear://P-WIZ-6` -> `entityKind: "project"`, `externalId: "P-WOS-17"`
 */
const LINEAR_WORK_REF_PATTERN =
  /^linear:\/\/(?:(P)-)?([A-Za-z][A-Za-z0-9]{1,15})-([1-9][0-9]*)$/;

/**
 * Deterministically parses and normalizes a `linear://` work-ref URI without network I/O.
 */
export function parseLinearWorkRef(uri: string): ExecutionWorkRef | null {
  const trimmed = uri.trim();
  const match = LINEAR_WORK_REF_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const projectPrefix = match[1];
  const rawTeamKey = match[2];
  const rawNumber = match[3];
  if (!rawTeamKey || !rawNumber) {
    return null;
  }
  const num = Number(rawNumber);
  if (!Number.isSafeInteger(num) || num <= 0) {
    return null;
  }
  const teamKey = rawTeamKey.toUpperCase();
  const isProject = projectPrefix !== undefined;
  const externalId = isProject ? `P-${teamKey}-${num}` : `${teamKey}-${num}`;
  return {
    uri: `linear://${externalId}`,
    scheme: "linear",
    externalId,
    entityKind: isProject ? "project" : "issue",
    teamKey,
    number: num,
  };
}

const GENERIC_EXTERNAL_WORK_REF_PATTERN = /^([a-z][a-z0-9+.-]*):\/\/(\S+)$/;

/**
 * Tracker-neutral parser for any syntactically valid `<scheme>://<target>` work-ref URI
 * (`D016`, `WOS-110` / `WOS-111`). Delegates `linear://` URIs to `parseLinearWorkRef` and returns
 * a normalized `ExecutionWorkRef` for any other valid external scheme (`github://`, `jira://`,
 * `wizwork://`, `https://`, etc.) so non-Linear projects never fail offline verification or drift audits.
 */
export function parseGenericExternalWorkRef(uri: string): ExecutionWorkRef | null {
  const trimmed = uri.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const linear = parseLinearWorkRef(trimmed);
  if (linear !== null) {
    return linear;
  }
  const match = GENERIC_EXTERNAL_WORK_REF_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const scheme = match[1]?.toLowerCase() ?? "";
  const externalId = match[2] ?? "";
  if (scheme.length === 0 || externalId.length === 0) {
    return null;
  }
  return {
    uri: `${scheme}://${externalId}`,
    scheme,
    externalId,
  };
}

const LEADING_ROUTING_TAG_PATTERN =
  /^(?:\[\s*(?:triage|frontier|economy|needs\s+frontier)\s*\]\s*)+/i;

/**
 * Enforces the `AGENTS.md` §6 quarantine title invariant: strips any self-routing tier prefix
 * (`[Frontier]`, `[Economy]`, `[Triage]`) and prefixes exactly one `[Triage] ` marker.
 */
export function sanitizeQuarantinedFindingTitle(rawTitle: string): string {
  const cleaned = rawTitle.trim().replace(LEADING_ROUTING_TAG_PATTERN, "").trim();
  if (cleaned.length === 0) {
    throw new Error("Quarantined finding title must contain non-empty text after prefix normalization.");
  }
  return `[Triage] ${cleaned}`;
}

const FORBIDDEN_QUARANTINE_LABELS = new Set(["tier:frontier", "tier:economy"]);

/**
 * Enforces the `AGENTS.md` §6 quarantine label invariant: guarantees `"finding"` and `"wikiwiz"`
 * while stripping forbidden self-routing `"tier:frontier"` / `"tier:economy"` labels.
 */
export function sanitizeQuarantinedFindingLabels(
  labels?: readonly string[],
): readonly string[] {
  const normalized = new Set<string>(["finding", "wikiwiz"]);
  if (labels) {
    for (const raw of labels) {
      const trimmed = raw.trim();
      if (trimmed.length === 0) continue;
      if (FORBIDDEN_QUARANTINE_LABELS.has(trimmed.toLowerCase())) {
        continue;
      }
      normalized.add(trimmed);
    }
  }
  return [...normalized].sort();
}
