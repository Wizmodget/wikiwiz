/**
 * Host-neutral incremental session distiller (`D015`, `WOS-100`).
 *
 * Extracted from `wikiwiz-dsh-plugin/src/host/session-distiller.ts` so every harness
 * (DSH, Antigravity, Claude Code, Codex, Cursor) distils into canonical WikiWiz knowledge through
 * one engine. Nothing here knows about a host session handle, a Cordis context, or a transcript
 * format: the caller hands over a canonical {@link IncrementalSessionSlice} produced by a
 * `SessionTranscriptAdapter`, plus a host-supplied {@link WikiWizLlmAdapter}.
 *
 * The pipeline is unchanged from the DSH implementation (`D007` / `D008`):
 *
 * 1. **Watermark** — `telemetry_meta` per `(workspaceId, sessionId)` via
 *    `TelemetryStoreContract.getSessionWatermark`; only `seq > watermark` turns are read.
 * 2. **Auto-capture gate** — `D010` `Auto-capture from chats` is consulted *before* opening a
 *    runtime or touching the model. Off means off: the watermark advances and nothing else runs.
 * 3. **Batch & distil** — human prose up to `4,000` chars and conclusions up to `1,600` chars are
 *    chunked into `<= 12,000`-char prompts (`chunkSessionTurnsForDistillation`).
 * 4. **Capture** — parsed items flow through `captureKnowledge`, which is `D003`-safe: autonomous
 *    types become `exploratory` notes, human-governed types become staged proposals.
 * 5. **Advance once** — the watermark only moves after *every* batch settles cleanly, so a partial
 *    distillation is retried in full instead of silently dropping a batch.
 */

import {
  DISTILLATION_BATCH_MAX_CHARS,
  MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE,
  stripSystemReminderBlocks,
  TOOL_TRANSITION_EXCERPT_MAX_CHARS,
} from "@wikiwiz/core";
import type {
  CanonicalVaultRootResolver,
  CanonicalSessionTurn,
  DshHumanMessageExcerpt,
  IncrementalSessionSlice,
  NodeType,
  ProposalProducerTier,
  ScopeSelector,
  ToolTransitionReceipt,
} from "@wikiwiz/core";

import type { BuiltLlmPrompt, WikiWizAiModelSelection, WikiWizLlmAdapter } from "../contracts.js";
import {
  chunkSessionTurnsForDistillation,
  clipSessionDistillationText,
  extractAtPathReferences,
  parseSessionDistillationOutput,
  SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS,
  SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS,
} from "../prompts.js";
import type {
  ExploratoryCaptureCandidateNode,
  ParsedSessionDistillationOutput,
} from "../prompts.js";
import type { CaptureKnowledgeInput } from "../capture.js";
import { captureKnowledge } from "../capture.js";
import { resolveCanonicalWorkspaceRoot } from "../runtime.js";
import type { WorkspaceRuntime } from "../runtime.js";
import { scrubInlineSecrets } from "../secret-scrubber.js";
import { withWorkspaceTelemetry } from "../telemetry.js";

/** Maximum distilled items captured per LLM batch. */
const DEFAULT_MAX_DISTILLED_ITEMS = 3 as const;

/** Maximum IDs handed to the prompt so it stays inside a small, deterministic window. */
const MAX_EXISTING_NODE_IDS = 200 as const;

/** Maximum referenced paths forwarded to the prompt (`D008` batching keeps the prompt bounded). */
const MAX_REFERENCED_PATHS = 20 as const;

/** Hard cap reserved for the tool-transition section so human turns always keep priority (`<= 12,000`). */
const MAX_TOOL_TRANSITION_SECTION_CHARS = 3_200 as const;

/** Minimum batch chars preserved for `humanTurns` + `assistantConclusions` when packing receipts. */
const MIN_TURN_BATCH_CHARS = 2_000 as const;

const PROMPT_FOOTER_MARKER = "Return ONLY <session_distillation>{...}</session_distillation>.";

const TOOL_TRANSITION_SYSTEM_RULE =
  "6. When extracting a `landmine-trap` (or `env-fact`) from `Tool transitions`, cite its empirical `provenanceUri` (for example `dsh://session/<id>#seq=<n>`) inside `rationale`.";

/** One captured item receipt returned to callers and tests. */
export interface SessionDistilledCaptureReceipt {
  readonly title: string;
  readonly kind: WikiWizCaptureInputKind;
  readonly outcome: "saved-exploratory-note" | "staged-proposal";
  readonly nodeId: string;
  readonly relativePath: string;
  readonly proposalId?: string;
}

/** Capture kind aliased so this module never imports the browser-safety-sensitive union twice. */
type WikiWizCaptureInputKind = CaptureKnowledgeInput["kind"];

/** Why one checkpoint finished without capturing (mirrors the DSH distiller's reasons). */
export type HostNeutralDistillationReason =
  | "no-workspace"
  | "no-llm"
  | "no-new-events"
  | "routine"
  | "unparseable"
  | "captured"
  /** `D010` `Auto-capture from chats` is off: watermark advanced, zero LLM calls. */
  | "disabled";

/** Outcome of one incremental distillation checkpoint. */
export interface HostNeutralDistillationResult {
  readonly sessionId: string;
  readonly workspacePath: string;
  readonly distilled: boolean;
  readonly reason?: HostNeutralDistillationReason;
  /** Inclusive highest turn `seq` now covered by the watermark. */
  readonly watermarkSeq: number;
  readonly captured: readonly SessionDistilledCaptureReceipt[];
}

/** The `ai.settings` slice the distiller needs (`D010`). */
export interface HostNeutralDistillerAiSettings {
  isAutoCaptureEnabled(workspacePath: string): boolean;
  resolveEffectiveSelection?(workspacePath: string): Promise<WikiWizAiModelSelection | null>;
}

/** One canonical slice to distil. Every field is host-neutral plain data. */
export interface DistillSessionSliceInput {
  readonly sessionId: string;
  /** Session working directory or vault root; canonicalized through `D008` here. */
  readonly workspaceRoot: string;
  readonly slice: IncrementalSessionSlice;
  readonly sessionTitle?: string | null;
  /** `false` for subagent sessions, whose turns are never human steering (`D007`). */
  readonly includeHumanTurns?: boolean;
  /** Optional abort signal checked between chunks so partial progress stays committed. */
  readonly signal?: AbortSignal;
}

/** Options for {@link createHostNeutralSessionDistiller}. */
export interface HostNeutralDistillerOptions {
  /** Opens a canonical `git-ref` (`refs/heads/main`) runtime for one workspace path. */
  readonly openRuntime: (workspacePath: string) => WorkspaceRuntime;
  /** Host-selected model adapter; `isAvailable() === false` disables distillation. */
  readonly llm: WikiWizLlmAdapter;
  /** Producer identity recorded on staged proposals. */
  readonly producerId?: string;
  /** Producer cognitive posture recorded on staged proposals. */
  readonly modelTier?: ProposalProducerTier;
  /** Maximum items distilled per LLM batch (default 3, clamped to `1..5`). */
  readonly maxItems?: number;
  /** Optional canonical primary-vault resolver (`D008`). */
  readonly resolveCanonicalVaultRoot?: CanonicalVaultRootResolver;
  /** Optional `$WIKIWIZ_HOME` override for resolving `managed-separate` bindings (`D018`). */
  readonly homeDir?: string;
  /** Optional `registry.json` path override for resolving `managed-separate` bindings (`D018`). */
  readonly registryPath?: string;
  /** Optional `ai.settings` gate (`D010` `Auto-capture from chats`). */
  readonly aiSettings?: HostNeutralDistillerAiSettings;
  /** Optional diagnostic sink; never throws. */
  readonly warn?: (message: string, error?: unknown) => void;
}

/** The host-neutral distiller handle. */
export interface HostNeutralSessionDistiller {
  /** Distils one canonical slice; never throws. */
  distillSlice(input: DistillSessionSliceInput): Promise<HostNeutralDistillationResult>;
}

function safeWarn(
  options: HostNeutralDistillerOptions,
  message: string,
  error?: unknown,
): void {
  if (options.warn === undefined) {
    return;
  }
  try {
    options.warn(message, error);
  } catch {
    // Diagnostics must never break the caller.
  }
}

/**
 * Converts canonical turns into the clipped human excerpts the distillation prompt expects.
 *
 * Host adapters already strip injected instruction frames; `stripSystemReminderBlocks` runs again
 * as a cheap guard so a harness that forwards raw transcript text cannot leak its own scaffolding
 * into a canonical note.
 */
export function canonicalTurnsToHumanExcerpts(
  turns: readonly CanonicalSessionTurn[],
): readonly DshHumanMessageExcerpt[] {
  const excerpts: DshHumanMessageExcerpt[] = [];
  for (const turn of turns) {
    if (turn.role !== "human") {
      continue;
    }
    const cleaned = stripSystemReminderBlocks(turn.text ?? "");
    if (cleaned.trim().length === 0) {
      continue;
    }
    const scrubbed = scrubInlineSecrets(cleaned).text;
    excerpts.push({
      seq: turn.seq,
      timestampIso: turn.timestampIso,
      text: clipSessionDistillationText(scrubbed, SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS),
    });
  }
  return excerpts;
}

/** Converts canonical assistant turns into clipped conclusion strings (`D008`). */
export function canonicalTurnsToAssistantConclusions(
  turns: readonly CanonicalSessionTurn[],
): readonly string[] {
  const conclusions: string[] = [];
  for (const turn of turns) {
    if (turn.role !== "assistant") {
      continue;
    }
    const text = (turn.text ?? "").trim();
    if (text.length === 0) {
      continue;
    }
    const scrubbed = scrubInlineSecrets(text).text;
    conclusions.push(
      clipSessionDistillationText(scrubbed, SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS),
    );
  }
  return conclusions;
}

/** Highest monotonic turn `seq` in one slice (`-1` when empty). */
function highestTurnSeq(turns: readonly CanonicalSessionTurn[], fallback: number): number {
  let highest = fallback;
  for (const turn of turns) {
    if (typeof turn.seq === "number" && Number.isFinite(turn.seq) && turn.seq > highest) {
      highest = Math.trunc(turn.seq);
    }
  }
  return highest;
}

/**
 * Scrubs secrets and bounds excerpt lengths on tool-transition receipts before prompt injection
 * (`WOS-202` + `WOS-205`).
 */
export function scrubToolTransitionReceipts(
  receipts: readonly ToolTransitionReceipt[] | undefined,
  afterSeq: number,
  harnessId: string,
  sessionId: string,
): ToolTransitionReceipt[] {
  if (!receipts || receipts.length === 0) {
    return [];
  }
  const filtered: ToolTransitionReceipt[] = [];
  for (const receipt of receipts) {
    if (receipt.seq !== undefined && Number.isFinite(receipt.seq) && Math.trunc(receipt.seq) <= afterSeq) {
      continue;
    }
    const commandOrTool = scrubInlineSecrets(receipt.commandOrTool).text.trim().slice(0, 120);
    const errorExcerpt = scrubInlineSecrets(receipt.errorExcerpt)
      .text.trim()
      .slice(0, TOOL_TRANSITION_EXCERPT_MAX_CHARS);
    const recoveryExcerpt = scrubInlineSecrets(receipt.recoveryExcerpt)
      .text.trim()
      .slice(0, TOOL_TRANSITION_EXCERPT_MAX_CHARS);
    const targetPath =
      receipt.targetPath !== undefined && receipt.targetPath.trim().length > 0
        ? scrubInlineSecrets(receipt.targetPath).text.trim()
        : undefined;
    const seq =
      receipt.seq !== undefined && Number.isFinite(receipt.seq) ? Math.trunc(receipt.seq) : undefined;
    const provenanceUri =
      receipt.provenanceUri !== undefined && receipt.provenanceUri.trim().length > 0
        ? receipt.provenanceUri.trim()
        : `${harnessId}://session/${sessionId}${seq !== undefined ? `#seq=${seq}` : ""}`;

    filtered.push({
      commandOrTool,
      errorExcerpt,
      recoveryExcerpt,
      outcome: receipt.outcome,
      ...(seq !== undefined ? { seq } : {}),
      ...(targetPath !== undefined ? { targetPath } : {}),
      provenanceUri,
    });
  }
  return filtered.slice(-MAX_TOOL_TRANSITION_RECEIPTS_PER_SLICE);
}

function formatToolTransitionReceiptLine(receipt: ToolTransitionReceipt): string {
  const seqTag = receipt.seq !== undefined ? ` seq=${receipt.seq}` : "";
  const pathTag = receipt.targetPath ? ` path=${receipt.targetPath}` : "";
  const provTag = receipt.provenanceUri ? ` ref=${receipt.provenanceUri}` : "";
  return `[transition:${receipt.outcome}${seqTag}${pathTag}${provTag}] ${receipt.commandOrTool} | fail: ${receipt.errorExcerpt} | fix: ${receipt.recoveryExcerpt}`;
}

function highestReceiptSeq(receipts: readonly ToolTransitionReceipt[], fallback: number): number {
  let highest = fallback;
  for (const receipt of receipts) {
    if (receipt.seq !== undefined && Number.isFinite(receipt.seq) && Math.trunc(receipt.seq) > highest) {
      highest = Math.trunc(receipt.seq);
    }
  }
  return highest;
}

/**
 * Attaches empirical tool-transition provenance refs to a prompt while strictly enforcing
 * `DISTILLATION_BATCH_MAX_CHARS` (`12,000`) and keeping human turns intact.
 */
function attachToolTransitionReceiptsToPrompt(
  basePrompt: BuiltLlmPrompt,
  receipts: readonly ToolTransitionReceipt[],
): {
  readonly prompt: BuiltLlmPrompt;
  readonly includedReceipts: ToolTransitionReceipt[];
} {
  if (receipts.length === 0) {
    return { prompt: basePrompt, includedReceipts: [] };
  }

  const header = "Tool transitions (failure -> recovery evidence):";
  const footerIndex = basePrompt.user.lastIndexOf(PROMPT_FOOTER_MARKER);
  const userPrefix =
    footerIndex >= 0
      ? basePrompt.user.slice(0, footerIndex).trimEnd()
      : basePrompt.user.trimEnd();
  const userSuffix =
    footerIndex >= 0 ? basePrompt.user.slice(footerIndex) : PROMPT_FOOTER_MARKER;

  const availableBudget =
    DISTILLATION_BATCH_MAX_CHARS - userPrefix.length - userSuffix.length - header.length - 8;
  if (availableBudget <= 0) {
    return { prompt: basePrompt, includedReceipts: [] };
  }

  const fittedLines: string[] = [];
  const includedReceipts: ToolTransitionReceipt[] = [];
  let usedChars = 0;

  // Prefer the most recent receipts if a chunk runs tight against the 12,000-char ceiling.
  for (let i = receipts.length - 1; i >= 0; i -= 1) {
    const receipt = receipts[i]!;
    const line = formatToolTransitionReceiptLine(receipt);
    const addedLen = line.length + (fittedLines.length > 0 ? 1 : 0);
    if (usedChars + addedLen > availableBudget) {
      continue;
    }
    fittedLines.unshift(line);
    includedReceipts.unshift(receipt);
    usedChars += addedLen;
  }

  if (fittedLines.length === 0) {
    return { prompt: basePrompt, includedReceipts: [] };
  }

  const user = `${userPrefix}\n\n${header}\n${fittedLines.join("\n")}\n\n${userSuffix}`;
  const system = basePrompt.system.includes("Tool transitions")
    ? basePrompt.system
    : `${basePrompt.system}\n${TOOL_TRANSITION_SYSTEM_RULE}`;

  return {
    prompt: {
      ...basePrompt,
      system,
      user:
        user.length <= DISTILLATION_BATCH_MAX_CHARS
          ? user
          : user.slice(0, DISTILLATION_BATCH_MAX_CHARS),
    },
    includedReceipts,
  };
}

/**
 * Ensures any distilled `landmine-trap` / `landmine` item extracted from a chunk with tool
 * transitions carries at least one empirical `provenanceUri` in its `rationale`.
 */
function ensureToolTransitionProvenance(
  item: {
    readonly kind: WikiWizCaptureInputKind;
    readonly candidateNodeType: NodeType;
    readonly rationale: string;
  },
  chunkReceipts: readonly ToolTransitionReceipt[],
): string {
  const existing = item.rationale.trim();
  if (chunkReceipts.length === 0) {
    return existing;
  }
  const isTrap = item.kind === "landmine-trap" || item.candidateNodeType === "landmine";
  if (!isTrap) {
    return existing;
  }
  if (/[a-z][a-z0-9-]*:\/\/session\//iu.test(existing)) {
    return existing;
  }
  const ref = chunkReceipts[0]?.provenanceUri;
  if (!ref) {
    return existing;
  }
  return existing.length > 0 ? `${existing} (Provenance: ${ref})` : `Provenance: ${ref}`;
}

/** Maps one distilled item onto a `D003`-safe capture request. */
export function toCaptureInput(
  item: {
    readonly title: string;
    readonly summary: string;
    readonly kind: WikiWizCaptureInputKind;
    readonly scopes: readonly ScopeSelector[];
    readonly targetNodeId?: string;
    readonly candidateNodeType: NodeType;
    readonly rationale: string;
  },
  options: { readonly producerId: string; readonly modelTier: ProposalProducerTier },
): CaptureKnowledgeInput {
  const title = scrubInlineSecrets(item.title).text;
  const summary = scrubInlineSecrets(item.summary).text;
  const rationale = scrubInlineSecrets(item.rationale).text;
  return {
    title,
    summary,
    kind: item.kind,
    ...(item.scopes.length > 0 ? { scopes: item.scopes } : {}),
    ...(item.targetNodeId !== undefined ? { targetNodeId: item.targetNodeId } : {}),
    candidateNodeType: item.candidateNodeType,
    ...(rationale.length > 0 ? { rationale } : {}),
    producerId: options.producerId,
    modelTier: options.modelTier,
  };
}

/**
 * Advances one session watermark **without** opening a `WorkspaceRuntime` or calling the model
 * (`D010` `auto_capture_disabled`, `D015`).
 *
 * Only the declared `.wikiwiz/telemetry.sqlite` sidecar is opened, so switching auto-capture off
 * costs zero tokens. Advancing rather than freezing means re-enabling later never replays the turns
 * that accrued while it was off.
 */
function advanceWatermarkWithoutRuntime(
  workspacePath: string,
  sessionId: string,
  nextWatermark: number,
  currentWatermark: number,
): number {
  if (nextWatermark <= currentWatermark) {
    return currentWatermark;
  }
  const advanced = withWorkspaceTelemetry(workspacePath, (handle) =>
    handle.telemetryStore.upsertSessionWatermark({
      workspaceId: handle.workspaceId,
      sessionId,
      sessionWatermarkSeq: nextWatermark,
    }),
  );
  return advanced === null ? currentWatermark : nextWatermark;
}

/**
 * Creates the host-neutral incremental distiller.
 *
 * Callers own transcript discovery: they pass exactly the canonical slice for one session, and the
 * engine owns watermarking, batching, model calls, `D003`-safe capture, and retry semantics.
 */
export function createHostNeutralSessionDistiller(
  options: HostNeutralDistillerOptions,
): HostNeutralSessionDistiller {
  const maxItems = Math.min(
    5,
    Math.max(1, Math.trunc(options.maxItems ?? DEFAULT_MAX_DISTILLED_ITEMS)),
  );
  const producerId = options.producerId?.trim() || "host-session-distiller";
  const modelTier: ProposalProducerTier = options.modelTier ?? "economy";

  const distillSlice = async (
    input: DistillSessionSliceInput,
  ): Promise<HostNeutralDistillationResult> => {
    const sessionId = input.sessionId.trim() || "unknown-session";
    const workspacePath = resolveCanonicalWorkspaceRoot(input.workspaceRoot, {
      ...(options.resolveCanonicalVaultRoot !== undefined
        ? { resolveCanonicalVaultRoot: options.resolveCanonicalVaultRoot }
        : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(options.registryPath !== undefined ? { registryPath: options.registryPath } : {}),
    });
    if (workspacePath === null) {
      return {
        sessionId,
        workspacePath: "",
        distilled: false,
        reason: "no-workspace",
        watermarkSeq: -1,
        captured: [],
      };
    }

    const cursorSeq = input.slice.watermarkSeq >= 0 ? input.slice.watermarkSeq : -1;
    const pendingTurns = input.slice.turns.filter(
      (turn) => typeof turn.seq === "number" && Number.isFinite(turn.seq) && turn.seq > cursorSeq,
    );
    const sliceWatermark = Math.max(
      cursorSeq,
      highestTurnSeq(pendingTurns, cursorSeq),
      typeof input.slice.watermarkSeq === "number" ? Math.trunc(input.slice.watermarkSeq) : cursorSeq,
    );

    // `D010` gate: read the setting before opening a runtime or touching the model.
    let autoCaptureEnabled = true;
    if (options.aiSettings !== undefined) {
      try {
        autoCaptureEnabled = options.aiSettings.isAutoCaptureEnabled(workspacePath);
      } catch (error) {
        safeWarn(options, "WikiWiz auto-capture setting could not be read.", error);
      }
    }

    if (!autoCaptureEnabled) {
      const watermarkSeq = withWorkspaceTelemetry(workspacePath, (handle) => {
        const existing = handle.telemetryStore.getSessionWatermark(handle.workspaceId, sessionId);
        return {
          current: existing?.sessionWatermarkSeq ?? -1,
          workspaceId: handle.workspaceId,
        };
      });
      const current = watermarkSeq?.current ?? -1;
      return {
        sessionId,
        workspacePath,
        distilled: false,
        reason: "disabled",
        watermarkSeq: advanceWatermarkWithoutRuntime(workspacePath, sessionId, sliceWatermark, current),
        captured: [],
      };
    }

    if (!options.llm.isAvailable()) {
      return {
        sessionId,
        workspacePath,
        distilled: false,
        reason: "no-llm",
        watermarkSeq: -1,
        captured: [],
      };
    }

    const runtime = options.openRuntime(workspacePath);
    try {
      const prepared = runtime.prepare();
      const workspaceId = prepared.snapshot.manifest.workspace.id;
      const cursor = prepared.telemetryStore.getSessionWatermark(workspaceId, sessionId);
      const afterSeq = cursor?.sessionWatermarkSeq ?? -1;
      const turns = input.slice.turns.filter(
        (turn) => typeof turn.seq === "number" && Number.isFinite(turn.seq) && turn.seq > afterSeq,
      );
      const pendingToolReceipts = scrubToolTransitionReceipts(
        input.slice.toolTransitionReceipts,
        afterSeq,
        input.slice.harnessId,
        sessionId,
      );
      const nextWatermark = Math.max(
        afterSeq,
        highestTurnSeq(turns, afterSeq),
        highestReceiptSeq(pendingToolReceipts, afterSeq),
        sliceWatermark,
      );
      if (turns.length === 0 && pendingToolReceipts.length === 0 && nextWatermark <= afterSeq) {
        return {
          sessionId,
          workspacePath,
          distilled: false,
          reason: "no-new-events",
          watermarkSeq: afterSeq,
          captured: [],
        };
      }

      const humanTurns =
        input.includeHumanTurns === false ? [] : canonicalTurnsToHumanExcerpts(turns);
      if (humanTurns.length === 0 && pendingToolReceipts.length === 0) {
        try {
          prepared.telemetryStore.upsertSessionWatermark({
            workspaceId,
            sessionId,
            sessionWatermarkSeq: nextWatermark,
          });
        } catch (error) {
          safeWarn(options, "WikiWiz session watermark write failed.", error);
        }
        return {
          sessionId,
          workspacePath,
          distilled: false,
          reason: "routine",
          watermarkSeq: nextWatermark,
          captured: [],
        };
      }

      const assistantConclusions = canonicalTurnsToAssistantConclusions(turns);
      const referencedPaths = [
        ...new Set([
          ...input.slice.referencedPaths,
          ...humanTurns.flatMap((turn) => extractAtPathReferences(turn.text)),
          ...turns.flatMap((turn) => turn.touchedPaths ?? []),
          ...pendingToolReceipts.flatMap((receipt) => (receipt.targetPath ? [receipt.targetPath] : [])),
        ]),
      ]
        .filter((value) => typeof value === "string" && value.length > 0)
        .slice(0, MAX_REFERENCED_PATHS);
      const existingNodeIds = prepared.snapshot.nodes
        .map((node) => node.id)
        .slice(0, MAX_EXISTING_NODE_IDS);

      const estimatedReceiptBudget =
        pendingToolReceipts.length > 0
          ? Math.min(
              MAX_TOOL_TRANSITION_SECTION_CHARS,
              pendingToolReceipts.reduce(
                (total, receipt) => total + formatToolTransitionReceiptLine(receipt).length + 1,
                96,
              ),
            )
          : 0;
      const chunkMaxBatchChars = Math.max(
        MIN_TURN_BATCH_CHARS,
        DISTILLATION_BATCH_MAX_CHARS - estimatedReceiptBudget,
      );

      const rawChunks = chunkSessionTurnsForDistillation({
        workspaceId,
        sessionId,
        sessionTitle: input.sessionTitle ?? input.slice.title ?? null,
        humanTurns,
        assistantConclusions,
        referencedPaths,
        existingNodeIds,
        maxItems,
        maxBatchChars: chunkMaxBatchChars,
      });

      interface DistillationChunkPlan {
        readonly prompt: BuiltLlmPrompt;
        readonly receipts: readonly ToolTransitionReceipt[];
        readonly chunkWatermarkSeq: number;
      }

      const chunkPlans: DistillationChunkPlan[] = [];
      if (rawChunks.length === 0 && pendingToolReceipts.length > 0) {
        // Tool-transition-only slice (zero human prose): synthesize one grounded prompt.
        const fallbackHeader = [
          `Workspace: ${workspaceId} (extract at most ${maxItems} high-signal items; allowed kinds: decision-hint, design-research, landmine-trap, working-note)`,
          input.sessionTitle ?? input.slice.title
            ? `Session title: ${(input.sessionTitle ?? input.slice.title ?? "").trim().slice(0, 140)}`
            : `Session ID: ${sessionId}`,
          referencedPaths.length > 0 ? `Referenced paths: ${referencedPaths.join(", ").slice(0, 800)}` : "",
          existingNodeIds.length > 0 ? `Existing node IDs: ${existingNodeIds.slice(0, 40).join(", ").slice(0, 1200)}` : "",
          "",
          "Human turns:",
          "(none)",
          "",
          "Assistant conclusions:",
          "(none)",
          "",
          PROMPT_FOOTER_MARKER,
        ]
          .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
          .join("\n");
        const attached = attachToolTransitionReceiptsToPrompt(
          {
            system:
              "You are the WikiWiz Session Knowledge Distiller (`D007`). Extract only verified, non-obvious runtime landmines from the tool failure-to-recovery evidence below. Respond with ONLY valid JSON inside <session_distillation>...</session_distillation>.",
            user: fallbackHeader,
            maxTokens: 768,
            temperature: 0.1,
            purpose: "wikiwiz-session-distillation",
          },
          pendingToolReceipts,
        );
        chunkPlans.push({
          prompt: attached.prompt,
          receipts: attached.includedReceipts,
          chunkWatermarkSeq: nextWatermark,
        });
      } else {
        for (let i = 0; i < rawChunks.length; i += 1) {
          const chunk = rawChunks[i]!;
          const isFirst = i === 0;
          const isLast = i === rawChunks.length - 1;
          const prevEndSeq = !isFirst ? (rawChunks[i - 1]?.endSeq ?? null) : null;
          const chunkEndSeq = chunk.endSeq;
          const chunkReceipts = pendingToolReceipts.filter((receipt) => {
            if (receipt.seq === undefined) {
              return isLast;
            }
            if (!isFirst && prevEndSeq !== null && receipt.seq <= prevEndSeq) {
              return false;
            }
            if (!isLast && chunkEndSeq !== null && receipt.seq > chunkEndSeq) {
              return false;
            }
            return true;
          });
          const attached = attachToolTransitionReceiptsToPrompt(chunk.prompt, chunkReceipts);
          const turnWatermark = highestTurnSeq(
            chunk.humanTurns.map((h) => ({
              seq: h.seq,
              timestampIso: h.timestampIso,
              role: "human" as const,
              text: h.text,
            })),
            chunkEndSeq ?? afterSeq,
          );
          const chunkWatermarkSeq = isLast
            ? nextWatermark
            : Math.max(afterSeq, turnWatermark, highestReceiptSeq(attached.includedReceipts, afterSeq));
          chunkPlans.push({
            prompt: attached.prompt,
            receipts: attached.includedReceipts,
            chunkWatermarkSeq,
          });
        }
      }

      const captured: SessionDistilledCaptureReceipt[] = [];
      let lastCommittedWatermark = afterSeq;
      // `D011`: notes written earlier in this checkpoint are invisible to the single prepared
      // snapshot, so remember them and let a later near-duplicate item coalesce into them.
      const capturePassMemory: ExploratoryCaptureCandidateNode[] = [];
      if (chunkPlans.length > 0) {
        let effectiveRoute: WikiWizAiModelSelection | null = null;
        if (typeof options.aiSettings?.resolveEffectiveSelection === "function") {
          try {
            effectiveRoute = await options.aiSettings.resolveEffectiveSelection(workspacePath);
          } catch (error) {
            safeWarn(options, "WikiWiz background AI model route could not be resolved.", error);
          }
        }
        for (const plan of chunkPlans) {
          if (input.signal?.aborted === true) {
            return {
              sessionId,
              workspacePath,
              distilled: captured.length > 0,
              reason: "no-llm",
              watermarkSeq: lastCommittedWatermark,
              captured,
            };
          }

          let raw: string | null;
          try {
            raw = await options.llm.complete(
              plan.prompt,
              effectiveRoute !== null ? { route: effectiveRoute } : undefined,
            );
          } catch (error) {
            safeWarn(options, "WikiWiz session distillation model call failed.", error);
            raw = null;
          }
          if (raw === null) {
            // Prior settled chunks remain committed at `lastCommittedWatermark`; retry resumes here.
            return {
              sessionId,
              workspacePath,
              distilled: captured.length > 0,
              reason: "no-llm",
              watermarkSeq: lastCommittedWatermark,
              captured,
            };
          }

          const parsed: ParsedSessionDistillationOutput | null = parseSessionDistillationOutput(
            raw,
            maxItems,
          );
          if (parsed === null) {
            return {
              sessionId,
              workspacePath,
              distilled: captured.length > 0,
              reason: "unparseable",
              watermarkSeq: lastCommittedWatermark,
              captured,
            };
          }

          if (!parsed.skippedAsRoutine) {
            for (const item of parsed.items) {
              try {
                const rationale = ensureToolTransitionProvenance(item, plan.receipts);
                const captureInput = toCaptureInput(
                  { ...item, rationale },
                  { producerId, modelTier },
                );
                const output = captureKnowledge(
                  runtime,
                  captureInput,
                  undefined,
                  prepared,
                  capturePassMemory,
                );
                captured.push({
                  title: captureInput.title,
                  kind: output.kind,
                  outcome: output.outcome,
                  nodeId: output.nodeId,
                  relativePath: output.relativePath,
                  ...(output.proposalId !== undefined ? { proposalId: output.proposalId } : {}),
                });
              } catch (error) {
                safeWarn(options, `WikiWiz session capture failed for "${item.title}".`, error);
              }
            }
          }

          // Chunk-atomic watermark advancement: commit immediately after each settled chunk.
          if (plan.chunkWatermarkSeq > lastCommittedWatermark) {
            try {
              prepared.telemetryStore.upsertSessionWatermark({
                workspaceId,
                sessionId,
                sessionWatermarkSeq: plan.chunkWatermarkSeq,
              });
              lastCommittedWatermark = plan.chunkWatermarkSeq;
            } catch (error) {
              safeWarn(options, "WikiWiz session watermark write failed.", error);
            }
          }
        }
      } else if (nextWatermark > lastCommittedWatermark) {
        try {
          prepared.telemetryStore.upsertSessionWatermark({
            workspaceId,
            sessionId,
            sessionWatermarkSeq: nextWatermark,
          });
          lastCommittedWatermark = nextWatermark;
        } catch (error) {
          safeWarn(options, "WikiWiz session watermark write failed.", error);
        }
      }

      if (captured.length === 0) {
        return {
          sessionId,
          workspacePath,
          distilled: false,
          reason: "routine",
          watermarkSeq: lastCommittedWatermark,
          captured: [],
        };
      }

      return {
        sessionId,
        workspacePath,
        distilled: true,
        reason: "captured",
        watermarkSeq: lastCommittedWatermark,
        captured,
      };
    } finally {
      runtime.close();
    }
  };

  return {
    async distillSlice(input: DistillSessionSliceInput): Promise<HostNeutralDistillationResult> {
      try {
        return await distillSlice(input);
      } catch (error) {
        safeWarn(options, "WikiWiz session distillation failed.", error);
        return {
          sessionId: input.sessionId.trim() || "unknown-session",
          workspacePath: "",
          distilled: false,
          reason: "unparseable",
          watermarkSeq: -1,
          captured: [],
        };
      }
    },
  };
}
