import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSessionDistillationPrompt,
  chunkSessionTurnsForDistillation,
  clipSessionDistillationText,
  collapseScopeToAreaKey,
  detectGuardedGitBashAction,
  DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
  estimateUtf8Tokens,
  formatPreExecuteGuardrailDenial,
  formatStaticTurn1TripwireMap,
  parseDshToolCallArguments,
  SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS,
  SESSION_DISTILLATION_BATCH_MAX_CHARS,
  SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS,
  summarizeGuardrailScopeCounts,
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
  WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME,
  WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS,
  WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
  WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS,
} from "../../src/contracts/index.js";
import type {
  DshHostContext,
  DshPreExecuteDecision,
  DshPreExecuteListener,
  DshToolExecution,
  ScopeSelector,
} from "../../src/contracts/index.js";

describe("Sprint 5 Contracts: DSH tools/pre-execute, Scale-Invariant Domain Map & 4,000-Char Distillation (`D008`, `WOS-51`)", () => {
  it("locks audited DSH tools/pre-execute waterfall types, next() delegation, and tool/call argument parsing", async () => {
    assert.equal(WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME, "WikiWizGuardrailGateError");
    assert.equal(WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE, "WIKIWIZ_CHECK_REQUIRED");

    const checkedPaths = new Set<string>();
    const gate: DshPreExecuteListener = async (exec, next) => {
      const args = parseDshToolCallArguments(exec.arguments);
      const filePath = typeof args?.file_path === "string" ? args.file_path : null;
      if ((exec.name === "edit" || exec.name === "write") && filePath === "src/billing/charge.ts") {
        if (!checkedPaths.has(filePath)) {
          return {
            kind: "deny",
            reason: formatPreExecuteGuardrailDenial({
              toolName: exec.name,
              paths: [filePath],
              guardrails: [
                {
                  nodeId: "landmine-idempotent-charges",
                  kind: "landmine",
                  title: "Require idempotency keys on billing charges",
                  summary: "Pass idempotencyKey to stripe.charges.create to prevent duplicate charges.",
                },
              ],
            }),
            info: {
              name: WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_NAME,
              code: WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE,
            },
          };
        }
      }
      // Waterfall rule (`practices.md`): always delegate via `return next()` when allowing!
      return next();
    };

    const registeredListeners: DshPreExecuteListener[] = [];
    const mockHostCtx: DshHostContext = {
      on(event: string, listener: (...args: any[]) => unknown) {
        if (event === "tools/pre-execute") {
          registeredListeners.push(listener as DshPreExecuteListener);
        }
        return () => {};
      },
    };
    mockHostCtx.on?.("tools/pre-execute", gate);
    assert.equal(registeredListeners.length, 1);

    const makeExec = (name: string, args: unknown): DshToolExecution => ({
      callId: `call-${name}`,
      rootCallId: `call-${name}`,
      token: Symbol("dsh.tool.execution"),
      name,
      arguments: args,
      signal: new AbortController().signal,
    });

    let downstreamCalled = 0;
    const nextAllow = async (): Promise<DshPreExecuteDecision> => {
      downstreamCalled += 1;
      return { kind: "allow" };
    };

    // 1. Unguarded path delegates straight through `next()`
    const unguarded = await registeredListeners[0]!(
      makeExec("edit", { file_path: "src/utils/math.ts" }),
      nextAllow,
    );
    assert.deepEqual(unguarded, { kind: "allow" });
    assert.equal(downstreamCalled, 1);

    // 2. First unchecked guarded edit denies with actionable wikiwiz_check call
    const denied = await registeredListeners[0]!(
      makeExec("edit", { file_path: "src/billing/charge.ts" }),
      nextAllow,
    );
    assert.equal(denied.kind, "deny");
    assert.equal(downstreamCalled, 1, "denied pre-execute must not invoke downstream next()");
    if (denied.kind === "deny") {
      assert.match(denied.reason, /landmine-idempotent-charges/);
      assert.match(denied.reason, /`wikiwiz_check` \(paths: "src\/billing\/charge\.ts"/);
      assert.equal(denied.info?.code, WIKIWIZ_PRE_EXECUTE_DENIAL_ERROR_CODE);
    }

    // 3. After `wikiwiz_check` covers the path, retry delegates via `next()` cleanly
    checkedPaths.add("src/billing/charge.ts");
    const allowedAfterCheck = await registeredListeners[0]!(
      makeExec("edit", { file_path: "src/billing/charge.ts" }),
      nextAllow,
    );
    assert.deepEqual(allowedAfterCheck, { kind: "allow" });
    assert.equal(downstreamCalled, 2);

    // 4. Verify `parseDshToolCallArguments` handles Native JSON strings, PTC objects, and bad input
    assert.deepEqual(
      parseDshToolCallArguments('{"paths":["src/billing/charge.ts"],"plan_summary":"Add key"}'),
      { paths: ["src/billing/charge.ts"], plan_summary: "Add key" },
    );
    assert.deepEqual(
      parseDshToolCallArguments({ node_id: "D008-unified-vault-overlay-and-pre-execute-guardrails" }),
      { node_id: "D008-unified-vault-overlay-and-pre-execute-guardrails" },
    );
    assert.deepEqual(parseDshToolCallArguments(""), {});
    assert.equal(parseDshToolCallArguments("{broken-json"), null);
    assert.equal(parseDshToolCallArguments(["array-not-record"]), null);
    assert.equal(parseDshToolCallArguments(null), null);
  });

  it("keeps formatStaticTurn1TripwireMap <= 250 tokens on 200-node and 500-node vaults with zero dropped scope coverage", () => {
    assert.equal(WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS, 250);
    assert.equal(WIKIWIZ_TURN1_TRIPWIRE_MAX_TOKENS, 350);

    assert.equal(
      collapseScopeToAreaKey("path:packages/dsh-plugin/src/host/pre-execute-gate.ts"),
      "packages/dsh-plugin/**",
    );
    assert.equal(collapseScopeToAreaKey("path:wiki/decisions/D008.md"), "wiki/**");
    assert.equal(collapseScopeToAreaKey("domain:dsh-plugin"), "domain:dsh-plugin");

    // Simulate a 220-guardrail monorepo vault across 10 realistic packages & domains
    const areas = [
      "path:packages/dsh-plugin/src/host/index.ts",
      "path:packages/core/src/git/vault-reader.ts",
      "path:packages/cli/src/commands/verify.ts",
      "path:src/billing/charge.ts",
      "path:src/auth/session.ts",
      "domain:dsh-plugin",
      "domain:storage-architecture",
      "domain:context-compiler",
      "domain:design",
      "surface:dsh-web-gui",
    ];
    const syntheticNodes = Array.from({ length: 220 }, (_, i) => ({
      scopes: [areas[i % areas.length]!, areas[(i + 3) % areas.length]!],
      isLandmine: i % 3 === 0,
    }));

    const scopeCounts = summarizeGuardrailScopeCounts(syntheticNodes);
    assert.equal(scopeCounts.length, 10);

    const decisionIds = Array.from(
      { length: 35 },
      (_, i) => `D${String(i + 1).padStart(3, "0")}-architectural-ruling-${i + 1}`,
    );
    const landmineIds = Array.from(
      { length: 74 },
      (_, i) => `landmine-subtle-production-trap-number-${i + 1}`,
    );

    const map220 = formatStaticTurn1TripwireMap({
      workspaceId: "large-vault",
      workspaceName: "Large Enterprise Vault",
      scopeCounts,
      totalGuardrailCount: 220,
      totalLandmineCount: landmineIds.length,
      totalDecisionCount: decisionIds.length,
      decisionIds,
      landmineIds,
    });

    assert.ok(
      map220.tokensUsed <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
      `Expected <= 250 tokens on 220-guardrail vault, got ${map220.tokensUsed}`,
    );
    assert.equal(map220.droppedScopeCount, 0);
    assert.equal(map220.coveredScopes.length, 10, "All 10 governed areas must be represented");
    assert.match(map220.text, /Guarded areas \(220 rules\):/);
    assert.match(map220.text, /Decisions \(35\): D001\.\.D035/);
    assert.match(map220.text, /packages\/dsh-plugin\/\*\*/);

    // Extreme stress test: 500 guardrails across 60 distinct synthetic domains -> still <= 250 tokens & 0 silent drops!
    const sixtyScopes = Array.from({ length: 60 }, (_, idx) => ({
      scope: idx % 2 === 0 ? `domain:area-${idx}` : `packages/service-${idx}/**`,
      landmineCount: 3,
      guardrailCount: 6,
      totalCount: 9,
    }));
    const map500 = formatStaticTurn1TripwireMap({
      workspaceId: "mega-vault",
      workspaceName: "Mega Vault",
      scopeCounts: sixtyScopes,
      totalGuardrailCount: 540,
      totalLandmineCount: 180,
      totalDecisionCount: 90,
      decisionIds: Array.from({ length: 90 }, (_, i) => `D${String(i + 1).padStart(3, "0")}-rule`),
      governedScopes: sixtyScopes
        .filter((s) => s.scope.startsWith("domain:"))
        .map((s) => s.scope as ScopeSelector),
    });

    assert.ok(
      map500.tokensUsed <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
      `Expected <= 250 tokens on 540-guardrail / 60-area vault, got ${map500.tokensUsed}`,
    );
    assert.equal(map500.droppedScopeCount, 0);
    assert.equal(map500.coveredScopes.length, 60);
    assert.match(map500.text, /\+\d+ more \(/);
  });

  it("formats actionable pre-execute guardrail denials and detects git commit/merge/push/PR bash commands accurately", () => {
    assert.equal(detectGuardedGitBashAction('git commit -m "feat: add billing"'), "git commit");
    assert.equal(detectGuardedGitBashAction("git -C .worktrees/wos-54 commit --amend"), "git commit");
    assert.equal(detectGuardedGitBashAction("pnpm test && git push origin main"), "git push");
    assert.equal(detectGuardedGitBashAction("git merge feature/branch"), "git merge");
    assert.equal(detectGuardedGitBashAction('gh pr create --title "Ship it"'), "gh pr create");

    // Safe read-only commands and quoted strings must NOT trigger the git gate
    assert.equal(detectGuardedGitBashAction("git status --porcelain -z"), null);
    assert.equal(detectGuardedGitBashAction("git diff HEAD~1"), null);
    assert.equal(detectGuardedGitBashAction("git rev-parse --git-common-dir"), null);
    assert.equal(detectGuardedGitBashAction('echo "remember to run git commit later"'), null);
    assert.equal(detectGuardedGitBashAction(""), null);

    const editDenial = formatPreExecuteGuardrailDenial({
      toolName: "write",
      paths: ["./packages/dsh-plugin/src/client/index.ts"],
      guardrails: [
        {
          nodeId: "landmine-dsh-client-lazy-cjs-and-ui-primitives-ban",
          kind: "landmine",
          title: "Use Lazy-CJS and avoid internal UI primitives",
          summary: "Never require @deepseek-ai/dsh-client-ui-primitives.",
          invariants: { lazy_cjs_loader: true },
        },
      ],
    });
    assert.ok(editDenial.length <= WIKIWIZ_PRE_EXECUTE_DENIAL_MAX_CHARS);
    assert.ok(editDenial.length < DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS);
    assert.match(editDenial, /paused `write` on `packages\/dsh-plugin\/src\/client\/index\.ts`/);
    assert.match(editDenial, /\[invariants: lazy_cjs_loader=true\]/);
    assert.match(
      editDenial,
      /`wikiwiz_check` \(paths: "packages\/dsh-plugin\/src\/client\/index\.ts", plan_summary: "<intended edit>"\)/,
    );
    assert.equal(
      editDenial.includes("{") || editDenial.includes('["'),
      false,
      "denial prose must not embed JSON/JSON5 braces or string arrays that Gemini functionResponse gateways strip",
    );

    const gitDenial = formatPreExecuteGuardrailDenial({
      toolName: "bash",
      trigger: "git-operation",
      gitAction: "git commit",
      paths: ["src/billing/charge.ts", "src/billing/refund.ts"],
      guardrails: [
        {
          nodeId: "landmine-idempotent-charges",
          kind: "landmine",
          title: "Idempotent Stripe charges",
        },
      ],
    });
    assert.match(gitDenial, /paused `bash` \(`git commit`\)/);
    assert.match(gitDenial, /changes_summary: "<summary of edits>"/);
  });

  it("preserves 4,000-char multi-paragraph human turns and batches long sessions into <= 12,000-char chunks", () => {
    assert.equal(SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS, 4000);
    assert.equal(SESSION_DISTILLATION_ASSISTANT_CONCLUSION_MAX_CHARS, 1600);
    assert.equal(SESSION_DISTILLATION_BATCH_MAX_CHARS, 12000);

    // A 2,800-char 4-paragraph human design critique must survive 100% verbatim (no 420-char cutoff!)
    const multiParagraphHumanTurn = [
      "Paragraph 1: When an agent runs inside `.worktrees/wos-52`, staging a proposal into the worktree's local `.wikiwiz/staging.sqlite` strands it when the worktree is removed.",
      "Paragraph 2: In addition, saving an edit in the WikiWiz WYSIWYG editor writes to the primary vault's working tree before `git commit`, so `node_read` must overlay dirty `M`/`A`/`??` files without letting clean drifted files shadow `refs/heads/main` (`D001`).",
      "Paragraph 3: " + "Detailed architectural rationale sentence for paragraph three. ".repeat(34),
      "Paragraph 4 (Final Ruling): Lock `resolveCanonicalVaultRoot` via `--git-common-dir` and enforce `wikiwiz_check` in `tools/pre-execute` with zero friction on unguarded files.",
    ].join("\n\n");
    assert.ok(
      multiParagraphHumanTurn.length > 2200 &&
        multiParagraphHumanTurn.length < SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS,
    );

    const singlePrompt = buildSessionDistillationPrompt({
      workspaceId: "wikiwiz",
      sessionId: "sess-long-turn",
      sessionTitle: "Sprint 5 Architecture Critique",
      humanTurns: [
        {
          seq: 12,
          timestampIso: "2026-12-03T21:15:00.000Z",
          text: multiParagraphHumanTurn,
        },
      ],
      assistantConclusions: [
        "Conclusion A: " + "Confirmed every requirement across packages/core and packages/dsh-plugin. ".repeat(16),
      ],
    });
    assert.ok(singlePrompt.user.includes("Paragraph 1:"));
    assert.ok(singlePrompt.user.includes("Paragraph 4 (Final Ruling):"));
    assert.ok(singlePrompt.user.length <= SESSION_DISTILLATION_BATCH_MAX_CHARS);

    // Oversized 6,000-char single message clips to <= 4,000 chars while keeping head & tail markers
    const oversized = `HEAD_MARKER ${"alpha ".repeat(900)} TAIL_MARKER`;
    const clipped = clipSessionDistillationText(oversized, SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS);
    assert.ok(clipped.length <= SESSION_DISTILLATION_HUMAN_TURN_MAX_CHARS);
    assert.match(clipped, /^HEAD_MARKER/);
    assert.match(clipped, /TAIL_MARKER$/);

    // Multi-batch session: 9 long human turns (~3,300 chars each = ~29,700 chars) + 6 conclusions (~1,400 chars each)
    const manyHumanTurns = Array.from({ length: 9 }, (_, i) => ({
      seq: (i + 1) * 10,
      timestampIso: `2026-12-03T21:${String(10 + i).padStart(2, "0")}:00.000Z`,
      text: `TURN_${i + 1}_START\n\n${"Substantive product feedback sentence. ".repeat(75)}\n\nTURN_${i + 1}_END`,
    }));
    const manyConclusions = Array.from(
      { length: 6 },
      (_, i) => `CONCLUSION_${i + 1}_START ${"Verified implementation detail. ".repeat(38)} CONCLUSION_${i + 1}_END`,
    );

    const chunks = chunkSessionTurnsForDistillation({
      workspaceId: "wikiwiz",
      sessionId: "sess-multi-batch",
      sessionTitle: "Multi-Hour Product Session",
      humanTurns: manyHumanTurns,
      assistantConclusions: manyConclusions,
      referencedPaths: ["packages/core/src/git/vault-reader.ts"],
      existingNodeIds: ["D001-hybrid-git-markdown-storage", "D007-pull-first-context-check-and-session-distillation"],
    });

    assert.ok(chunks.length >= 3, `Expected >= 3 batches for ~38k chars, got ${chunks.length}`);
    for (let idx = 0; idx < chunks.length; idx += 1) {
      const chunk = chunks[idx]!;
      assert.equal(chunk.chunkIndex, idx);
      assert.equal(chunk.totalChunks, chunks.length);
      assert.ok(
        chunk.prompt.user.length <= SESSION_DISTILLATION_BATCH_MAX_CHARS,
        `Chunk ${idx} exceeded 12,000 chars: ${chunk.prompt.user.length}`,
      );
      assert.match(chunk.prompt.user, new RegExp(`batch ${idx + 1} of ${chunks.length}`));
    }

    // Every single turn (1..9) and conclusion (1..6) must survive across the chunks with both START and END intact!
    const combinedPrompts = chunks.map((c) => c.prompt.user).join("\n");
    for (let i = 1; i <= 9; i += 1) {
      assert.match(combinedPrompts, new RegExp(`TURN_${i}_START`));
      assert.match(combinedPrompts, new RegExp(`TURN_${i}_END`));
    }
    for (let i = 1; i <= 6; i += 1) {
      assert.match(combinedPrompts, new RegExp(`CONCLUSION_${i}_START`));
      assert.match(combinedPrompts, new RegExp(`CONCLUSION_${i}_END`));
    }

    assert.deepEqual(
      chunkSessionTurnsForDistillation({
        workspaceId: "wikiwiz",
        sessionId: "sess-empty",
        humanTurns: [],
        assistantConclusions: [],
      }),
      [],
    );
  });
});
