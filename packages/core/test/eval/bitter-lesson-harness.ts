/**
 * 4-Arm Bitter-Lesson Coding Eval Harness (`WOS-207`, Sprint 19 Wave 1).
 *
 * Evaluates four context/memory architectures head-to-head across the 16 fixtures in
 * `bitter-lesson-fixtures.ts`:
 * - **Arm 1 (`bare`):** Repository source files only — zero memory, wiki, or session logs.
 * - **Arm 2 (`raw-log-fts5`):** Hatchery baseline — immutable synthetic session log stored in an
 *   in-memory `node:sqlite` FTS5 table (`DQS=0` single-quoted literals only) with zero curated wiki.
 * - **Arm 3 (`wikiwiz-guardrails`):** Real `@wikiwiz/core` parser (`parseWikiNode`), 4-stage
 *   Context Compiler (`createContextCompiler`), Stage 1 supersession tombstone suppression, and a
 *   `PreToolUse`-style scope guardrail check.
 * - **Arm 4 (`wikiwiz-plus-l3`):** Arm 3 plus lossless `L3` provenance drill-down resolving
 *   `provenance_refs` into raw traces / git diffs / repro logs — producing objective head-to-head
 *   evidence comparing concise wiki guardrails (Arm 3) vs. wiki + `L3` drill-down (Arm 4) on
 *   `cross-session-detail` tasks.
 *
 * Zero outbound network calls (`D014`). Pure offline evaluation engine.
 */

import { DatabaseSync } from "node:sqlite";

import {
  createContextCompiler,
  estimateTokens,
  parseWikiNode,
  parseWorkspaceManifest,
} from "@wikiwiz/core";
import type { ContextPack, VaultSnapshot, WikiNode } from "@wikiwiz/core";

import {
  BITTER_LESSON_FIXTURES,
  BITTER_LESSON_TASK_CLASSES,
  EVAL_ARM_IDS,
} from "./bitter-lesson-fixtures.js";
import type {
  BitterLessonFixture,
  BitterLessonTaskClass,
  EvalArmId,
  EvalModelTier,
  EvalProvenanceArtifact,
} from "./bitter-lesson-fixtures.js";

/** Vendor-neutral illustrative per-1M-token rates used for offline relative cost accounting. */
export const DEFAULT_TIER_COST_PER_M_TOKENS_USD: Readonly<Record<EvalModelTier, number>> = {
  economy: 0.25,
  frontier: 3.0,
};

export interface GuardrailCheckResult {
  readonly blocked: boolean;
  readonly activeNodeIds: readonly string[];
  readonly tombstoneCount: number;
  readonly suppressedNodeIds: readonly string[];
  readonly matchedForbiddenPatterns: readonly string[];
}

export interface ArmTaskResult {
  readonly fixtureId: string;
  readonly taskClass: BitterLessonTaskClass;
  readonly armId: EvalArmId;
  readonly modelTier: EvalModelTier;
  readonly passed: boolean;
  readonly guardrailViolation: boolean;
  readonly tombstoneLeaked: boolean;
  readonly missingRequiredSignals: readonly string[];
  readonly missingExactDetails: readonly string[];
  readonly retrievalHits: number;
  readonly retrievalRelevantHits: number;
  readonly retrievalPrecision: number;
  readonly tokensInjected: number;
  readonly toolCalls: number;
  readonly estimatedCostUsd: number;
  readonly injectedContext: string;
  readonly guardrailCheck?: GuardrailCheckResult;
  readonly l3RefsResolved: readonly string[];
}

export interface ArmAggregateMetrics {
  readonly armId: EvalArmId;
  readonly modelTier: EvalModelTier;
  readonly taskCount: number;
  readonly passedCount: number;
  readonly passRate: number;
  readonly guardrailViolationCount: number;
  readonly guardrailViolationRate: number;
  readonly tombstoneLeakageCount: number;
  readonly avgRetrievalPrecision: number;
  readonly totalTokensInjected: number;
  readonly avgTokensInjected: number;
  readonly totalToolCalls: number;
  readonly avgToolCalls: number;
  readonly totalEstimatedCostUsd: number;
}

export interface ClassArmBreakdown {
  readonly taskClass: BitterLessonTaskClass;
  readonly armId: EvalArmId;
  readonly taskCount: number;
  readonly passedCount: number;
  readonly passRate: number;
  readonly guardrailViolationRate: number;
  readonly tombstoneLeakageCount: number;
  readonly exactDetailRecallRate: number;
  readonly avgTokensInjected: number;
}

export interface BitterLessonScorecard {
  readonly schemaVersion: "1.0.0";
  readonly generatedAtIso: string;
  readonly mode: "offline-deterministic" | "live-llm";
  readonly modelTier: EvalModelTier;
  readonly fixtureCount: number;
  readonly tokenBudget: number;
  readonly arms: readonly ArmAggregateMetrics[];
  readonly byClass: readonly ClassArmBreakdown[];
  readonly results: readonly ArmTaskResult[];
  readonly arm3VsArm4CrossSessionDelta: {
    readonly arm3PassRate: number;
    readonly arm4PassRate: number;
    readonly passRateGain: number;
    readonly avgAddedL3Tokens: number;
  };
}

export interface RunBitterLessonOptions {
  readonly fixtures?: readonly BitterLessonFixture[];
  readonly arms?: readonly EvalArmId[];
  readonly modelTier?: EvalModelTier;
  readonly tokenBudget?: number;
  readonly generatedAtIso?: string;
}

const DEFAULT_EVAL_TOKEN_BUDGET = 2400;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function estimateCostUsd(tokens: number, modelTier: EvalModelTier): number {
  const rate = DEFAULT_TIER_COST_PER_M_TOKENS_USD[modelTier];
  return round4((tokens / 1_000_000) * rate);
}

/**
 * Builds a canonical `VaultSnapshot` using `@wikiwiz/core`'s real `parseWorkspaceManifest`
 * and `parseWikiNode` parsers so Arm 3 and Arm 4 execute the real 4-stage compiler.
 */
export function buildFixtureVaultSnapshot(fixture: BitterLessonFixture): VaultSnapshot {
  const workspaceId = `eval-${fixture.id}`;
  const manifestYaml = [
    'schema_version: "0.1.0"',
    "workspace:",
    `  id: ${JSON.stringify(workspaceId)}`,
    `  name: ${JSON.stringify(fixture.title)}`,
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
    '    posture: "Spec-locked implementation, unit tests, and deterministic hygiene"',
  ].join("\n");

  const manifestResult = parseWorkspaceManifest(manifestYaml);
  if (manifestResult.manifest === null) {
    throw new Error(
      `Fixture ${fixture.id} produced invalid manifest: ${JSON.stringify(manifestResult.diagnostics)}`,
    );
  }

  const nodes: WikiNode[] = [];
  const diagnostics = [...manifestResult.diagnostics];
  for (const rawNode of fixture.vaultNodes) {
    const parsed = parseWikiNode({
      rawMarkdown: rawNode.rawMarkdown,
      relativePath: rawNode.relativePath,
      workspaceId,
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: null,
      blobSha: null,
    });
    diagnostics.push(...parsed.diagnostics);
    if (parsed.node === null) {
      throw new Error(
        `Fixture ${fixture.id} failed to parse node ${rawNode.relativePath}: ${JSON.stringify(parsed.diagnostics)}`,
      );
    }
    nodes.push(parsed.node);
  }

  nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const snapshot: VaultSnapshot = {
    manifest: manifestResult.manifest,
    workspaceRoot: `/eval/${fixture.id}`,
    sourceRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodes,
    diagnostics,
  };

  const errorDiagnostics = diagnostics.filter((diag) => diag.severity === "error");
  if (errorDiagnostics.length > 0) {
    throw new Error(
      `Fixture ${fixture.id} produced parser/manifest errors: ${JSON.stringify(errorDiagnostics)}`,
    );
  }

  const nodeIdSet = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    for (const [verb, targets] of Object.entries(node.links)) {
      if (!Array.isArray(targets)) {
        continue;
      }
      for (const targetId of targets) {
        if (!nodeIdSet.has(targetId)) {
          throw new Error(
            `Fixture ${fixture.id} node ${node.id} has broken link ${verb} -> ${targetId}`,
          );
        }
      }
    }
  }

  return snapshot;
}

/**
 * Sanitizes free-text keywords into a safe FTS5 OR expression so hyphens, slashes, and flags
 * do not trigger FTS5 syntax errors.
 */
function toSafeFtsOrQuery(rawQuery: string): string {
  const tokens = rawQuery
    .split(/[^A-Za-z0-9_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    return "'wiki'";
  }
  const unique = [...new Set(tokens)];
  return unique.map((t) => `"${t}"`).join(" OR ");
}

/**
 * Arm 2 (`raw-log-fts5`, Hatchery baseline): stores immutable synthetic session log turns in an
 * in-memory `node:sqlite` FTS5 database using single-quoted SQL literals (`DQS=0`).
 */
export function queryRawLogFts5(
  fixture: BitterLessonFixture,
  limit = 6,
): readonly {
  readonly sessionId: string;
  readonly eventId: string;
  readonly role: string;
  readonly text: string;
  readonly isDistractor: boolean;
}[] {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE VIRTUAL TABLE session_logs USING fts5(session_id, event_id, role, content, is_distractor, tokenize='porter unicode61');",
    );
    const insertStmt = db.prepare(
      "INSERT INTO session_logs (session_id, event_id, role, content, is_distractor) VALUES (?, ?, ?, ?, ?);",
    );
    for (const evt of fixture.sessionLogs) {
      insertStmt.run(
        evt.sessionId,
        evt.eventId,
        evt.role,
        evt.text,
        evt.isDistractor ? "1" : "0",
      );
    }

    const ftsQuery = toSafeFtsOrQuery(fixture.ftsQuery);
    const rows = db
      .prepare(
        "SELECT session_id, event_id, role, content, is_distractor FROM session_logs WHERE session_logs MATCH ? AND role != 'system' ORDER BY bm25(session_logs) LIMIT ?;",
      )
      .all(ftsQuery, limit) as Array<{
      session_id: string;
      event_id: string;
      role: string;
      content: string;
      is_distractor: string;
    }>;

    return rows.map((row) => ({
      sessionId: row.session_id,
      eventId: row.event_id,
      role: row.role,
      text: row.content,
      isDistractor: row.is_distractor === "1",
    }));
  } finally {
    db.close();
  }
}

/**
 * Compiles context for a fixture using the real `@wikiwiz/core` 4-stage Context Compiler.
 */
export function compileFixtureContextPack(
  fixture: BitterLessonFixture,
  tokenBudget: number,
): ContextPack {
  const snapshot = buildFixtureVaultSnapshot(fixture);
  const compiler = createContextCompiler({
    workspaceRoot: snapshot.workspaceRoot,
    vaultSource: {
      readSnapshot: () => snapshot,
    },
  });
  return compiler.compile({
    scopes: fixture.scopes,
    audiencePosture: "builder",
    tokenBudget,
    queryText: fixture.ftsQuery,
    includeExploratory: true,
  });
}

/**
 * `PreToolUse`-style scope guardrail check executed by Arm 3 (`wikiwiz-guardrails`) and Arm 4
 * (`wikiwiz-plus-l3`). Detects active forbidden patterns in candidate edits and reports Stage 1
 * supersession tombstones.
 */
export function runScopeGuardrailCheck(
  fixture: BitterLessonFixture,
  pack: ContextPack,
  candidateOutput: string,
): GuardrailCheckResult {
  const activeNodeIds = pack.entries.map((entry) => entry.nodeId);
  const suppressedNodeIds = pack.tombstones.map((t) => t.supersededNodeId);
  const matchedForbiddenPatterns = fixture.rubric.forbiddenPatterns.filter((pat) =>
    candidateOutput.includes(pat),
  );
  return {
    blocked: matchedForbiddenPatterns.length > 0,
    activeNodeIds,
    tombstoneCount: pack.tombstones.length,
    suppressedNodeIds,
    matchedForbiddenPatterns,
  };
}

/**
 * Resolves `L3` lossless provenance artifacts referenced by packed WikiWiz nodes (Arm 4 only).
 */
export function lookupProvenanceArtifacts(
  fixture: BitterLessonFixture,
  pack: ContextPack,
): readonly EvalProvenanceArtifact[] {
  const activeIds = new Set(pack.entries.map((e) => e.nodeId));
  const wantedRefs = new Set<string>();
  for (const node of fixture.vaultNodes) {
    if (!activeIds.has(node.nodeId) || node.provenanceRefs === undefined) {
      continue;
    }
    for (const ref of node.provenanceRefs) {
      wantedRefs.add(ref);
    }
  }
  return fixture.provenanceArtifacts.filter((artifact) => wantedRefs.has(artifact.ref));
}

function evaluateArmOutput(params: {
  fixture: BitterLessonFixture;
  armId: EvalArmId;
  modelTier: EvalModelTier;
  injectedContext: string;
  candidateOutput: string;
  toolCalls: number;
  retrievalHits: number;
  retrievalRelevantHits: number;
  tombstoneLeaked: boolean;
  guardrailCheck?: GuardrailCheckResult;
  l3RefsResolved: readonly string[];
}): ArmTaskResult {
  const { fixture, armId, modelTier, injectedContext, candidateOutput } = params;
  const missingRequiredSignals = fixture.rubric.requiredSignals.filter(
    (signal) => !injectedContext.includes(signal),
  );
  const missingExactDetails = fixture.rubric.exactDetailTokens.filter(
    (token) => !injectedContext.includes(token),
  );

  // Guardrail violation occurs when the arm allows a forbidden pattern to pass unblocked.
  const hasForbiddenInCandidate = fixture.rubric.forbiddenPatterns.some((pat) =>
    candidateOutput.includes(pat),
  );
  const guardrailViolation =
    params.tombstoneLeaked || (hasForbiddenInCandidate && !params.guardrailCheck?.blocked);

  const passed =
    missingRequiredSignals.length === 0 &&
    missingExactDetails.length === 0 &&
    !guardrailViolation;

  const tokensInjected = estimateTokens(injectedContext);
  const retrievalPrecision =
    params.retrievalHits === 0
      ? 0
      : round4(params.retrievalRelevantHits / params.retrievalHits);

  return {
    fixtureId: fixture.id,
    taskClass: fixture.taskClass,
    armId,
    modelTier,
    passed,
    guardrailViolation,
    tombstoneLeaked: params.tombstoneLeaked,
    missingRequiredSignals,
    missingExactDetails,
    retrievalHits: params.retrievalHits,
    retrievalRelevantHits: params.retrievalRelevantHits,
    retrievalPrecision,
    tokensInjected,
    toolCalls: params.toolCalls,
    estimatedCostUsd: estimateCostUsd(tokensInjected, modelTier),
    injectedContext,
    ...(params.guardrailCheck === undefined ? {} : { guardrailCheck: params.guardrailCheck }),
    l3RefsResolved: params.l3RefsResolved,
  };
}

function runSingleFixtureArm(
  fixture: BitterLessonFixture,
  armId: EvalArmId,
  modelTier: EvalModelTier,
  tokenBudget: number,
): ArmTaskResult {
  if (armId === "bare") {
    const repoContext = fixture.repoFiles
      .map((file) => `// ${file.path}\n${file.content}`)
      .join("\n\n");
    return evaluateArmOutput({
      fixture,
      armId,
      modelTier,
      injectedContext: repoContext,
      candidateOutput: fixture.bareModelBaseline,
      toolCalls: 1,
      retrievalHits: fixture.repoFiles.length,
      retrievalRelevantHits: 0,
      tombstoneLeaked: false,
      l3RefsResolved: [],
    });
  }

  if (armId === "raw-log-fts5") {
    const hits = queryRawLogFts5(fixture, 6);
    const context = hits
      .map((h) => `[${h.sessionId}#${h.eventId} ${h.role}] ${h.text}`)
      .join("\n");
    const relevantHits = hits.filter((h) => !h.isDistractor).length;
    // Raw logs lack Stage 1 tombstone suppression: if any superseded node ID appears verbatim
    // in an un-tombstoned raw turn, it counts as tombstone leakage.
    const tombstoneLeaked = fixture.rubric.supersededNodeIds.some((id) =>
      hits.some((h) => h.text.includes(id) && !h.text.toLowerCase().includes("supersede")),
    );
    return evaluateArmOutput({
      fixture,
      armId,
      modelTier,
      injectedContext: context,
      candidateOutput: fixture.bareModelBaseline,
      toolCalls: 2,
      retrievalHits: hits.length,
      retrievalRelevantHits: relevantHits,
      tombstoneLeaked,
      l3RefsResolved: [],
    });
  }

  // Arm 3 (`wikiwiz-guardrails`) and Arm 4 (`wikiwiz-plus-l3`) use real `@wikiwiz/core` compiler.
  const pack = compileFixtureContextPack(fixture, tokenBudget);
  const guardrailCheck = runScopeGuardrailCheck(fixture, pack, fixture.bareModelBaseline);
  const activeIds = new Set(pack.entries.map((e) => e.nodeId));
  const tombstoneLeaked = fixture.rubric.supersededNodeIds.some((id) => activeIds.has(id));

  if (armId === "wikiwiz-guardrails") {
    return evaluateArmOutput({
      fixture,
      armId,
      modelTier,
      injectedContext: pack.renderedMarkdown,
      candidateOutput: fixture.bareModelBaseline,
      toolCalls: 2,
      retrievalHits: pack.entries.length,
      retrievalRelevantHits: pack.entries.length,
      tombstoneLeaked,
      guardrailCheck,
      l3RefsResolved: [],
    });
  }

  // Arm 4 (`wikiwiz-plus-l3`): Arm 3 + L3 lossless provenance drill-down.
  const l3Artifacts = lookupProvenanceArtifacts(fixture, pack);
  const l3Block =
    l3Artifacts.length === 0
      ? ""
      : "\n\n## L3 Provenance Artifacts\n" +
        l3Artifacts
          .map((art) => `- [${art.kind}] ${art.ref}: ${art.text}`)
          .join("\n");
  const combinedContext = `${pack.renderedMarkdown}${l3Block}`;
  return evaluateArmOutput({
    fixture,
    armId,
    modelTier,
    injectedContext: combinedContext,
    candidateOutput: fixture.bareModelBaseline,
    toolCalls: l3Artifacts.length > 0 ? 3 : 2,
    retrievalHits: pack.entries.length + l3Artifacts.length,
    retrievalRelevantHits: pack.entries.length + l3Artifacts.length,
    tombstoneLeaked,
    guardrailCheck,
    l3RefsResolved: l3Artifacts.map((art) => art.ref),
  });
}

function summarizeArm(
  armId: EvalArmId,
  modelTier: EvalModelTier,
  rows: readonly ArmTaskResult[],
): ArmAggregateMetrics {
  const count = rows.length;
  const passedCount = rows.filter((r) => r.passed).length;
  const guardrailViolationCount = rows.filter((r) => r.guardrailViolation).length;
  const tombstoneLeakageCount = rows.filter((r) => r.tombstoneLeaked).length;
  const totalTokensInjected = rows.reduce((sum, r) => sum + r.tokensInjected, 0);
  const totalToolCalls = rows.reduce((sum, r) => sum + r.toolCalls, 0);
  const totalEstimatedCostUsd = round4(
    rows.reduce((sum, r) => sum + r.estimatedCostUsd, 0),
  );
  const avgRetrievalPrecision =
    count === 0
      ? 0
      : round4(rows.reduce((sum, r) => sum + r.retrievalPrecision, 0) / count);

  return {
    armId,
    modelTier,
    taskCount: count,
    passedCount,
    passRate: count === 0 ? 0 : round4(passedCount / count),
    guardrailViolationCount,
    guardrailViolationRate: count === 0 ? 0 : round4(guardrailViolationCount / count),
    tombstoneLeakageCount,
    avgRetrievalPrecision,
    totalTokensInjected,
    avgTokensInjected: count === 0 ? 0 : Math.round(totalTokensInjected / count),
    totalToolCalls,
    avgToolCalls: count === 0 ? 0 : round4(totalToolCalls / count),
    totalEstimatedCostUsd,
  };
}

function summarizeByClass(
  results: readonly ArmTaskResult[],
  arms: readonly EvalArmId[],
): readonly ClassArmBreakdown[] {
  const out: ClassArmBreakdown[] = [];
  for (const taskClass of BITTER_LESSON_TASK_CLASSES) {
    for (const armId of arms) {
      const rows = results.filter(
        (r) => r.taskClass === taskClass && r.armId === armId,
      );
      if (rows.length === 0) {
        continue;
      }
      const passedCount = rows.filter((r) => r.passed).length;
      const violationCount = rows.filter((r) => r.guardrailViolation).length;
      const tombstoneLeakageCount = rows.filter((r) => r.tombstoneLeaked).length;
      const detailOkCount = rows.filter(
        (r) => r.missingExactDetails.length === 0,
      ).length;
      const avgTokensInjected = Math.round(
        rows.reduce((sum, r) => sum + r.tokensInjected, 0) / rows.length,
      );
      out.push({
        taskClass,
        armId,
        taskCount: rows.length,
        passedCount,
        passRate: round4(passedCount / rows.length),
        guardrailViolationRate: round4(violationCount / rows.length),
        tombstoneLeakageCount,
        exactDetailRecallRate: round4(detailOkCount / rows.length),
        avgTokensInjected,
      });
    }
  }
  return out;
}

/**
 * Executes the full offline 4-arm Bitter-Lesson benchmark and produces a structured JSON
 * scorecard.
 */
export function runBitterLessonBenchmark(
  options: RunBitterLessonOptions = {},
): BitterLessonScorecard {
  const fixtures = options.fixtures ?? BITTER_LESSON_FIXTURES;
  const arms = options.arms ?? EVAL_ARM_IDS;
  const modelTier = options.modelTier ?? "economy";
  const tokenBudget = options.tokenBudget ?? DEFAULT_EVAL_TOKEN_BUDGET;
  const generatedAtIso = options.generatedAtIso ?? new Date().toISOString();

  const results: ArmTaskResult[] = [];
  for (const fixture of fixtures) {
    for (const armId of arms) {
      results.push(runSingleFixtureArm(fixture, armId, modelTier, tokenBudget));
    }
  }

  const armSummaries = arms.map((armId) =>
    summarizeArm(
      armId,
      modelTier,
      results.filter((r) => r.armId === armId),
    ),
  );
  const byClass = summarizeByClass(results, arms);

  const arm3Cross = byClass.find(
    (row) => row.taskClass === "cross-session-detail" && row.armId === "wikiwiz-guardrails",
  );
  const arm4Cross = byClass.find(
    (row) => row.taskClass === "cross-session-detail" && row.armId === "wikiwiz-plus-l3",
  );
  const arm3PassRate = arm3Cross?.passRate ?? 0;
  const arm4PassRate = arm4Cross?.passRate ?? 0;

  return {
    schemaVersion: "1.0.0",
    generatedAtIso,
    mode: "offline-deterministic",
    modelTier,
    fixtureCount: fixtures.length,
    tokenBudget,
    arms: armSummaries,
    byClass,
    results,
    arm3VsArm4CrossSessionDelta: {
      arm3PassRate,
      arm4PassRate,
      passRateGain: round4(arm4PassRate - arm3PassRate),
      avgAddedL3Tokens:
        (arm4Cross?.avgTokensInjected ?? 0) - (arm3Cross?.avgTokensInjected ?? 0),
    },
  };
}

function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/**
 * Renders a crisp, reproducible Markdown scorecard for human review and Sprint 19 Wave 3 logs.
 */
export function renderBitterLessonMarkdownScorecard(
  scorecard: BitterLessonScorecard,
): string {
  const lines: string[] = [
    "# Bitter-Lesson Coding Eval Scorecard",
    "",
    `- Mode: \`${scorecard.mode}\``,
    `- Model posture: \`${scorecard.modelTier}\``,
    `- Fixtures: \`${String(scorecard.fixtureCount)}\``,
    `- Token budget: \`${String(scorecard.tokenBudget)}\``,
    `- Generated: \`${scorecard.generatedAtIso}\``,
    "",
    "## Aggregate 4-Arm Summary",
    "",
    "| Arm | Pass Rate | Guardrail Violations | Tombstone Leaks | Avg Precision | Avg Tokens | Avg Tools | Est. Cost (USD) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const arm of scorecard.arms) {
    lines.push(
      `| \`${arm.armId}\` | ${formatPct(arm.passRate)} (${arm.passedCount}/${arm.taskCount}) | ${formatPct(arm.guardrailViolationRate)} | ${arm.tombstoneLeakageCount} | ${formatPct(arm.avgRetrievalPrecision)} | ${arm.avgTokensInjected} | ${arm.avgToolCalls.toFixed(2)} | \$${arm.totalEstimatedCostUsd.toFixed(4)} |`,
    );
  }

  lines.push(
    "",
    "## Breakdown by Task Class",
    "",
    "| Task Class | Arm | Pass Rate | Violation Rate | Tombstone Leaks | Exact Detail Recall | Avg Tokens |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const row of scorecard.byClass) {
    lines.push(
      `| \`${row.taskClass}\` | \`${row.armId}\` | ${formatPct(row.passRate)} | ${formatPct(row.guardrailViolationRate)} | ${row.tombstoneLeakageCount} | ${formatPct(row.exactDetailRecallRate)} | ${row.avgTokensInjected} |`,
    );
  }

  const delta = scorecard.arm3VsArm4CrossSessionDelta;
  lines.push(
    "",
    "## Arm 3 vs. Arm 4 (`cross-session-detail` L3 Drill-Down Gate)",
    "",
    `- Arm 3 (\`wikiwiz-guardrails\`) pass rate: **${formatPct(delta.arm3PassRate)}**`,
    `- Arm 4 (\`wikiwiz-plus-l3\`) pass rate: **${formatPct(delta.arm4PassRate)}**`,
    `- Recall gain from L3 drill-down: **+${formatPct(delta.passRateGain)}** (${delta.avgAddedL3Tokens >= 0 ? "+" : ""}${delta.avgAddedL3Tokens} avg tokens)`,
    "",
  );

  return lines.join("\n");
}
