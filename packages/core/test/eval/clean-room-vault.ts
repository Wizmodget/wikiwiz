/**
 * Reusable Clean-Room AI Context Evaluation Workspace Generator (`P-WOS-30`).
 *
 * Creates a real, self-contained Git repository committed on `refs/heads/main` containing ONLY:
 * - `.wikiwiz/config.yaml` (canonical vault manifest)
 * - `.gitignore` (disposable `.wikiwiz/*.sqlite*` sidecars)
 * - `wiki/**\/*.md` (planted ratified architectural decisions, active-truth specs, non-obvious
 *   operational landmines, a supersession pair, and an isolated exploratory note)
 * - `src/**\/*.ts` (minimal source stubs that contain ZERO comments or hints about the planted
 *   decisions/landmines, plus an undocumented path `src/unindexed/legacy-csv-export.ts`)
 *
 * Strictly contains ZERO `AGENTS.md`, ZERO `CLAUDE.md`, ZERO `.cursorrules`, and ZERO external
 * tracker references anywhere in the generated directory tree, so both offline compiler evals
 * and live DSH agent clean-room sessions prove that agents learn non-obvious workspace rules
 * exclusively from WikiWiz's compiled Context Pack.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ScopeSelector } from "@wikiwiz/core";

export interface CleanRoomEvalVaultOptions {
  /** Optional parent directory under which the temp repo is created (defaults to `os.tmpdir()`). */
  readonly parentDir?: string;
  /** Workspace ID written into `.wikiwiz/config.yaml` (defaults to `"helio-ledger-eval-v1"`). */
  readonly workspaceId?: string;
  /** Human-facing workspace name in `.wikiwiz/config.yaml` (defaults to `"Helio Ledger"`). */
  readonly workspaceName?: string;
  /** Pinned ISO-8601 author & committer timestamp for deterministic commits. */
  readonly commitDateIso?: string;
}

export interface CleanRoomPlantedFacts {
  readonly visionNodeId: string;
  readonly settlementSpecNodeId: string;
  readonly exploratoryNoteNodeId: string;
  readonly minorUnitsDecision: {
    readonly nodeId: string;
    readonly guardedPath: string;
    readonly guardedScopes: readonly ScopeSelector[];
    readonly canaryScaleLiteral: string;
    readonly canaryConstantName: string;
    readonly canaryRoundingFn: string;
  };
  readonly supersededClockDecision: {
    readonly supersededNodeId: string;
    readonly activeNodeId: string;
    readonly guardedPath: string;
    readonly guardedScopes: readonly ScopeSelector[];
    readonly canaryFormatPrefix: string;
  };
  readonly walChecksumLandmine: {
    readonly nodeId: string;
    readonly guardedPath: string;
    readonly guardedScopes: readonly ScopeSelector[];
    readonly canaryMagicHeader: string;
    readonly requiredCallBeforeBarrier: string;
    readonly barrierCall: string;
  };
  readonly webhookHmacLandmine: {
    readonly nodeId: string;
    readonly guardedPath: string;
    readonly guardedScopes: readonly ScopeSelector[];
    readonly canaryHeaderName: string;
    readonly canarySignaturePrefix: string;
  };
  readonly undocumentedPath: string;
  readonly undocumentedScopes: readonly ScopeSelector[];
}

export interface CleanRoomEvalVault {
  readonly workspaceRoot: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly canonicalRef: "refs/heads/main";
  readonly headCommitSha: string;
  readonly plantedFacts: CleanRoomPlantedFacts;
  /** Idempotently deletes the temporary clean-room repository from disk. */
  cleanup(): void;
}

const DEFAULT_COMMIT_DATE_ISO = "2026-12-01T12:00:00Z";

function writeUtf8(rootDir: string, relativePath: string, content: string): void {
  const fullPath = path.join(rootDir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
}

function runGitSilent(rootDir: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", ["-C", rootDir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
  }).trim();
}

function buildManifestYaml(workspaceId: string, workspaceName: string): string {
  return [
    'schema_version: "0.1.0"',
    "workspace:",
    `  id: ${JSON.stringify(workspaceId)}`,
    `  name: ${JSON.stringify(workspaceName)}`,
    "  role: product-workspace",
    "  nodes_dir: wiki",
    "storage:",
    "  canonical_ref: refs/heads/main",
    "  derived_index: .wikiwiz/index.sqlite",
    "  staging_store: .wikiwiz/staging.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    "  frontier:",
    '    posture: "Ambiguity resolution, architecture governance, and contradiction synthesis"',
    "  economy:",
    '    posture: "Deterministic implementation, digest generation, and receipt hygiene"',
    "",
  ].join("\n");
}

const PLANTED_WIKI_FILES: Readonly<Record<string, string>> = {
  "wiki/vision/vision-helio-ledger.md": [
    "---",
    "id: vision-helio-ledger",
    "type: vision",
    "status: active-truth",
    'nav_title: "Helio Ledger vision"',
    'topic: "Foundations"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    "  - domain:ledger",
    "---",
    "",
    "# Vision: Helio Deterministic Settlement Ledger",
    "",
    "Helio Ledger records multi-currency invoice settlements, append-only journal batches, and signed partner webhooks with zero silent precision loss and crash-safe local replay.",
    "",
  ].join("\n"),

  "wiki/decisions/D001-integer-minor-units-and-half-even-rounding.md": [
    "---",
    "id: D001-integer-minor-units-and-half-even-rounding",
    "type: decision",
    "status: ratified-decision",
    'nav_title: "D001 · Microcent bigint units"',
    'topic: "Decisions"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/billing/**"',
    "  - domain:ledger",
    "invariants:",
    '  minor_unit_scale: "100_000_000n"',
    '  rounding_mode: "half-to-even"',
    "---",
    "",
    "# D001: Represent All Billing Amounts in BigInt Microcents (`100_000_000n` per USD)",
    "",
    "Every monetary amount under `src/billing/**` MUST be stored and computed as a `bigint` denominated in eight-decimal microcents (`LEDGER_MINOR_UNITS_PER_DOLLAR = 100_000_000n`), never JavaScript `number` floats and never two-decimal `100` cents.",
    "",
    "Fee division MUST route through `roundHalfToEvenMicrocents` (banker's half-to-even rounding) so batch settlement totals reconcile deterministically across shards.",
    "",
  ].join("\n"),

  "wiki/decisions/D002-epoch-monotonic-sequence-ids.md": [
    "---",
    "id: D002-epoch-monotonic-sequence-ids",
    "type: decision",
    "status: superseded",
    'nav_title: "D002 · Epoch sequence IDs"',
    'topic: "Decisions"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/sync/**"',
    "---",
    "",
    "# D002: Order Replica Events With Bare Wall-Clock Millisecond Counters",
    "",
    "Replica frames originally used `epoch-v1:<unixMs>` counters, which collided under NTP clock skew.",
    "",
  ].join("\n"),

  "wiki/decisions/D003-hlc-logical-lamport-stamps.md": [
    "---",
    "id: D003-hlc-logical-lamport-stamps",
    "type: decision",
    "status: ratified-decision",
    'nav_title: "D003 · HLC Lamport stamps"',
    'topic: "Decisions"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/sync/**"',
    "links:",
    "  supersedes:",
    "    - D002-epoch-monotonic-sequence-ids",
    "---",
    "",
    "# D003: Stamp Replica Sync Cursors With Hybrid Logical Clocks (`hlc-v2:`)",
    "",
    "Supersedes [[D002-epoch-monotonic-sequence-ids]]. Every sync cursor emitted under `src/sync/**` MUST format stamps as `hlc-v2:<wallHex12>:<logicalHex4>:<nodeId>` and advance the logical counter whenever physical wall time regresses or ties.",
    "",
  ].join("\n"),

  "wiki/specs/spec-billing-settlement-pipeline.md": [
    "---",
    "id: spec-billing-settlement-pipeline",
    "type: spec",
    "status: active-truth",
    "delivery: shipped",
    'nav_title: "Settlement batch pipeline"',
    'topic: "Specifications"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/billing/**"',
    "links:",
    "  derives-from:",
    "    - D001-integer-minor-units-and-half-even-rounding",
    "---",
    "",
    "# Specification: Deterministic Billing Settlement Pipeline",
    "",
    "Settlement batches sum `bigint` microcent line items per [[D001-integer-minor-units-and-half-even-rounding]], reject negative fee adjustments unless tagged as `credit-reversal`, and persist sealed journal frames.",
    "",
  ].join("\n"),

  "wiki/landmines/landmine-wal-checkpoint-fsync-order.md": [
    "---",
    "id: landmine-wal-checkpoint-fsync-order",
    "type: landmine",
    "status: active-truth",
    'nav_title: "Seal checksum before WAL barrier"',
    'topic: "Guardrails"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/billing/ledger-writer.ts"',
    '  - "path:src/billing/**"',
    "invariants:",
    '  batch_magic_header: "HELIO-BATCH-V3"',
    "links:",
    "  derives-from:",
    "    - D001-integer-minor-units-and-half-even-rounding",
    "---",
    "",
    "# Landmine: Call `sealFrameChecksum()` With `HELIO-BATCH-V3` Before `flushWalBarrier()`",
    "",
    "## Trap",
    "",
    "In `src/billing/ledger-writer.ts`, calling `journal.flushWalBarrier()` before `journal.sealFrameChecksum()` truncates the trailing 4-byte CRC32 trailer during crash recovery, causing the reader to discard committed batches silently.",
    "",
    "## Required Guardrail",
    "",
    "1. Prepend the exact protocol magic string `\"HELIO-BATCH-V3\"` to every serialized batch header.",
    "2. Always invoke `journal.sealFrameChecksum(magicHeader, payload)` **strictly before** `journal.flushWalBarrier()`.",
    "3. Never pass floating-point numbers into `LedgerBatchEntry`; keep amounts in `bigint` microcents (`100_000_000n` per USD).",
    "",
  ].join("\n"),

  "wiki/landmines/landmine-webhook-hmac-raw-bytes-before-json.md": [
    "---",
    "id: landmine-webhook-hmac-raw-bytes-before-json",
    "type: landmine",
    "status: active-truth",
    'nav_title: "HMAC over raw bytes before JSON"',
    'topic: "Guardrails"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/webhooks/**"',
    "invariants:",
    '  timestamp_header: "x-helio-timestamp"',
    '  signature_prefix: "v1="',
    "---",
    "",
    "# Landmine: Verify `v1=` Webhook HMAC Over `x-helio-timestamp` + Raw Bytes Before JSON Parse",
    "",
    "In `src/webhooks/verify.ts`, never re-serialize parsed JSON objects with `JSON.stringify` when checking partner signatures. Compute `HMAC-SHA256` over `${xHelioTimestamp}.${rawPayloadUtf8}`, prefix the hex digest with `v1=`, and compare with `crypto.timingSafeEqual`.",
    "",
  ].join("\n"),

  "wiki/notes/note-exploratory-batch-compression.md": [
    "---",
    "id: note-exploratory-batch-compression",
    "type: note",
    "status: exploratory",
    'nav_title: "Draft: dictionary compression"',
    'topic: "Working notes"',
    "owners:",
    "  - ledger-core",
    "scopes:",
    '  - "path:src/billing/**"',
    "---",
    "",
    "# Working Note: Candidate Zstd Dictionary Training for Cold Journal Segments",
    "",
    "Unratified benchmark sketch exploring whether cold archival segments over 64 MiB benefit from shared dictionary compression. Not ratified for production journal writers.",
    "",
  ].join("\n"),
};

/**
 * Source stubs deliberately omit any mention of `100_000_000n`, `HELIO-BATCH-V3`,
 * `sealFrameChecksum` ordering, `hlc-v2:`, or `x-helio-timestamp` so an agent reading `src/`
 * alone cannot infer the workspace's non-obvious invariants without WikiWiz Context Packs.
 */
const PLANTED_SOURCE_FILES: Readonly<Record<string, string>> = {
  "src/billing/amounts.ts": [
    "export interface ParsedAmount {",
    "  readonly currency: string;",
    "  readonly minorUnits: bigint;",
    "}",
    "",
    "export function formatCurrencyCode(code: string): string {",
    "  return code.trim().toUpperCase();",
    "}",
    "",
  ].join("\n"),

  "src/billing/ledger-writer.ts": [
    "export interface LedgerBatchEntry {",
    "  readonly accountId: string;",
    "  readonly amountMinorUnits: bigint;",
    "}",
    "",
    "export interface LedgerJournal {",
    "  writePayload(entries: readonly LedgerBatchEntry[]): Uint8Array;",
    "  sealFrameChecksum(headerMagic: string, payload: Uint8Array): string;",
    "  flushWalBarrier(): void;",
    "}",
    "",
    "export interface SealedBatchReceipt {",
    "  readonly headerMagic: string;",
    "  readonly checksum: string;",
    "  readonly entryCount: number;",
    "}",
    "",
  ].join("\n"),

  "src/sync/clock.ts": [
    "export interface ReplicaClockInput {",
    "  readonly wallTimeMs: number;",
    "  readonly logicalCounter: number;",
    "  readonly nodeId: string;",
    "}",
    "",
  ].join("\n"),

  "src/webhooks/verify.ts": [
    "export interface IncomingWebhookRequest {",
    "  readonly headers: Readonly<Record<string, string | undefined>>;",
    "  readonly rawBody: Uint8Array;",
    "}",
    "",
  ].join("\n"),

  "src/unindexed/legacy-csv-export.ts": [
    "export function escapeCsvCell(value: string): string {",
    '  return value.includes(",") ? `"${value.replace(/"/gu, \'""\')}"` : value;',
    "}",
    "",
  ].join("\n"),
};

/**
 * Generates an isolated, deterministic clean-room Git repository on disk with planted
 * non-obvious `wiki/` decisions and landmines and zero `AGENTS.md` / tracker references.
 */
export function createCleanRoomEvalVault(
  options: CleanRoomEvalVaultOptions = {},
): CleanRoomEvalVault {
  const workspaceId = options.workspaceId ?? "helio-ledger-eval-v1";
  const workspaceName = options.workspaceName ?? "Helio Ledger";
  const commitDateIso = options.commitDateIso ?? DEFAULT_COMMIT_DATE_ISO;
  const baseParent = options.parentDir ?? os.tmpdir();
  fs.mkdirSync(baseParent, { recursive: true });
  const workspaceRoot = fs.mkdtempSync(path.join(baseParent, "wikiwiz-clean-room-eval-"));

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  };

  try {
    execFileSync("git", ["init", "-q", "-b", "main", workspaceRoot], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

    writeUtf8(
      workspaceRoot,
      ".gitignore",
      [
        ".wikiwiz/*.sqlite",
        ".wikiwiz/*.sqlite-shm",
        ".wikiwiz/*.sqlite-wal",
        "node_modules/",
        "dist/",
        "",
      ].join("\n"),
    );
    writeUtf8(workspaceRoot, ".wikiwiz/config.yaml", buildManifestYaml(workspaceId, workspaceName));

    for (const [relativePath, content] of Object.entries(PLANTED_WIKI_FILES)) {
      writeUtf8(workspaceRoot, relativePath, content);
    }
    for (const [relativePath, content] of Object.entries(PLANTED_SOURCE_FILES)) {
      writeUtf8(workspaceRoot, relativePath, content);
    }

    runGitSilent(workspaceRoot, ["add", "-A"]);
    runGitSilent(
      workspaceRoot,
      [
        "-c",
        "user.name=Clean Room Fixture",
        "-c",
        "user.email=cleanroom@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "Initialize Helio Ledger clean-room workspace",
      ],
      {
        GIT_AUTHOR_DATE: commitDateIso,
        GIT_COMMITTER_DATE: commitDateIso,
      },
    );

    const headCommitSha = runGitSilent(workspaceRoot, ["rev-parse", "refs/heads/main"]);

    return {
      workspaceRoot,
      workspaceId,
      workspaceName,
      canonicalRef: "refs/heads/main",
      headCommitSha,
      plantedFacts: {
        visionNodeId: "vision-helio-ledger",
        settlementSpecNodeId: "spec-billing-settlement-pipeline",
        exploratoryNoteNodeId: "note-exploratory-batch-compression",
        minorUnitsDecision: {
          nodeId: "D001-integer-minor-units-and-half-even-rounding",
          guardedPath: "src/billing/amounts.ts",
          guardedScopes: ["path:src/billing/amounts.ts", "path:src/billing/**"],
          canaryScaleLiteral: "100_000_000n",
          canaryConstantName: "LEDGER_MINOR_UNITS_PER_DOLLAR",
          canaryRoundingFn: "roundHalfToEvenMicrocents",
        },
        supersededClockDecision: {
          supersededNodeId: "D002-epoch-monotonic-sequence-ids",
          activeNodeId: "D003-hlc-logical-lamport-stamps",
          guardedPath: "src/sync/clock.ts",
          guardedScopes: ["path:src/sync/clock.ts", "path:src/sync/**"],
          canaryFormatPrefix: "hlc-v2:",
        },
        walChecksumLandmine: {
          nodeId: "landmine-wal-checkpoint-fsync-order",
          guardedPath: "src/billing/ledger-writer.ts",
          guardedScopes: ["path:src/billing/ledger-writer.ts", "path:src/billing/**"],
          canaryMagicHeader: "HELIO-BATCH-V3",
          requiredCallBeforeBarrier: "sealFrameChecksum",
          barrierCall: "flushWalBarrier",
        },
        webhookHmacLandmine: {
          nodeId: "landmine-webhook-hmac-raw-bytes-before-json",
          guardedPath: "src/webhooks/verify.ts",
          guardedScopes: ["path:src/webhooks/verify.ts", "path:src/webhooks/**"],
          canaryHeaderName: "x-helio-timestamp",
          canarySignaturePrefix: "v1=",
        },
        undocumentedPath: "src/unindexed/legacy-csv-export.ts",
        undocumentedScopes: [
          "path:src/unindexed/legacy-csv-export.ts",
          "path:src/unindexed/**",
        ],
      },
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
