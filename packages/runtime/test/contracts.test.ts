import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  APP_COPY_TEXT_MAX_CHARS,
  APP_COPY_TEXT_METHOD,
  CANONICAL_WIKIWIZ_SKILL_MD,
  CHANGES_UNDO_SWEEP_METHOD,
  CONTEXT_COMPILE_TOOL_PARAMETERS,
  DEFAULT_RATIFICATION_COMMIT_MODE,
  GRAPH_IMPACT_TOOL_PARAMETERS,
  NODE_READ_L2_MAX_CHARS,
  NODE_READ_TOOL_OUTPUT_SCHEMA,
  NODE_READ_TOOL_PARAMETERS,
  PRE_TOOL_USE_HARNESSES,
  PROPOSALS_GET_REVISION_METHOD,
  PROPOSALS_SUBMIT_TOOL_PARAMETERS,
  RATIFICATION_COMMIT_MODES,
  STOP_HOOK_CONTINUATION_MAX_TOKENS,
  STOP_HOOK_MATERIALITY_TRIGGERS,
  UNCOMMITTED_WIKI_FILE_CATEGORIES,
  UPDATE_APPLY_METHOD,
  UPDATE_INSTALL_PROVENANCES,
  WIKIWIZ_BYOK_PROVIDERS,
  WIKIWIZ_CANONICAL_TOOL_NAMES,
  WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CAPTURE_TOOL_PARAMETERS,
  WIKIWIZ_CHECK_INCLUDE_CONTEXT_TOKEN_BUDGET,
  WIKIWIZ_CHECK_POSTURES,
  WIKIWIZ_CHECK_RANKED_COMPACTION_MODES,
  WIKIWIZ_CHECK_RELATED_DOC_MATCH_REASONS,
  WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_CHECK_TOOL_PARAMETERS,
  WIKIWIZ_MODEL_FACING_TOOL_NAMES,
  WIKIWIZ_RETIRED_MODEL_TOOL_NAMES,
  WIKIWIZ_RPC_METHODS,
  WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA,
  WIKIWIZ_SEARCH_TOOL_PARAMETERS,
  WIKIWIZ_SKILL_MAX_CHARS,
  WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
  WORKSPACE_COMMIT_WIKI_METHOD,
  assertSupportedWikiWizJsonSchema,
  compileWikiWizParameterMap,
  connectUnifiedBackupAndMatch,
  createHostAgentCliAdapter,
  createNoopLlmAdapter,
  createRpcErrorEnvelope,
  createRpcSuccessEnvelope,
  createUninitializedWorkspaceSummary,
  defaultNodeTypeForCaptureKind,
  detectAvailableHostAgentCli,
  detectGuardedGitBashAction,
  estimateUtf8Tokens,
  formatStaticTurn1TripwireMap,
  formatStopHookContinuationReason,
  invalidateAutoReviewCache,
  isLocalDesktopPickerSupported,
  isPreToolUseHarness,
  isRatificationCommitMode,
  isStopHookMaterialityTrigger,
  isUpdateInstallProvenance,
  isWikiWizByokProvider,
  isWikiWizCanonicalToolName,
  isWikiWizCheckPosture,
  isWikiWizModelFacingToolName,
  isWikiWizRetiredModelToolName,
  isWikiWizRpcMethod,
  listAvailableStarterModels,
  measureToolPrunerBudget,
  pickLocalDesktopFolder,
  shouldEscalateCaptureToHumanInbox,
} from "../src/index.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

test("@wikiwiz/runtime contracts lock 20 RPC methods, 7 canonical tools, PreToolUse harnesses, and browser-safe purity", async () => {
  // 1. Source purity: `src/contracts.ts` must have zero `node:*` imports and zero `@deepseek-ai/*` strings
  const contractsSrc = fs.readFileSync(path.join(pkgRoot, "src/contracts.ts"), "utf8");
  assert.equal(/(?:from|import|require\s*\()\s*["']node:/u.test(contractsSrc), false, "contracts.ts must stay 100% browser-safe");
  assert.equal(contractsSrc.includes("@deepseek-ai/"), false, "contracts.ts must stay 100% host-neutral");
  assert.equal(contractsSrc.includes("DSH_HOME"), false, "contracts.ts must not reference DSH_HOME");

  // 2. RPC method map & envelopes
  assert.equal(WIKIWIZ_RPC_METHODS.length, 52);
  assert.equal(isWikiWizRpcMethod("proposals.draftCombined"), true);
  assert.equal(isWikiWizRpcMethod("proposals.restoreSuperseded"), true);
  assert.equal(CHANGES_UNDO_SWEEP_METHOD, "changes.undoSweep");
  assert.equal(UPDATE_APPLY_METHOD, "update.apply");
  assert.equal(APP_COPY_TEXT_METHOD, "app.copyText");
  assert.equal(APP_COPY_TEXT_MAX_CHARS, 32_768);
  assert.equal(isWikiWizRpcMethod("changes.undoSweep"), true);
  assert.equal(isWikiWizRpcMethod("update.apply"), true);
  assert.equal(isWikiWizRpcMethod("app.copyText"), true);
  assert.equal(PROPOSALS_GET_REVISION_METHOD, "proposals.getRevision");
  assert.equal(isWikiWizRpcMethod("proposals.getRevision"), true);
  assert.equal(isWikiWizRpcMethod("workspace.configurePlanning"), true);
  assert.equal(isWikiWizRpcMethod("workspace.register"), true);
  assert.equal(isWikiWizRpcMethod("storage.getStatus"), true);
  assert.equal(isWikiWizRpcMethod("changes.listRecent"), true);
  assert.equal(isWikiWizRpcMethod("approvals.getSettings"), true);
  assert.equal(isWikiWizRpcMethod("workspace.discoverOpenFolders"), true);
  assert.equal(isWikiWizRpcMethod("onboarding.initialize"), true);
  assert.equal(isWikiWizRpcMethod("ai.saveApiKey"), true);
  for (const method of WIKIWIZ_RPC_METHODS) {
    assert.equal(isWikiWizRpcMethod(method), true);
  }
  assert.equal(isWikiWizRpcMethod("unknown.method"), false);

  const uninit = createUninitializedWorkspaceSummary({ workspacePath: "/tmp/my-app" });
  assert.equal(uninit.workspaceId, "my-app");
  assert.equal(uninit.nodeCount, 0);

  const okEnv = createRpcSuccessEnvelope("req-1", {
    activeScopeMode: "unified-wizos",
    currentWorkspace: uninit,
    availableWorkspaces: [uninit],
    initialized: false,
    noWorkspace: true,
  });
  assert.equal(okEnv.ok, true);
  assert.equal(okEnv.id, "req-1");

  const errEnv = createRpcErrorEnvelope("req-2", "NOT_FOUND", "Missing node");
  assert.equal(errEnv.ok, false);
  assert.equal(errEnv.error.code, "NOT_FOUND");

  // 3. 6 canonical model-facing tools & JSON Schema validation (WOS-203)
  assert.deepEqual(WIKIWIZ_CANONICAL_TOOL_NAMES, [
    "wikiwiz_search",
    "node_read",
    "graph_impact",
    "wikiwiz_check",
    "wikiwiz_capture",
    "proposals_submit",
  ]);
  for (const toolName of WIKIWIZ_CANONICAL_TOOL_NAMES) {
    assert.equal(isWikiWizCanonicalToolName(toolName), true);
  }
  assert.equal(isWikiWizCanonicalToolName("bash"), false);

  for (const paramMap of [
    CONTEXT_COMPILE_TOOL_PARAMETERS,
    NODE_READ_TOOL_PARAMETERS,
    GRAPH_IMPACT_TOOL_PARAMETERS,
    PROPOSALS_SUBMIT_TOOL_PARAMETERS,
    WIKIWIZ_SEARCH_TOOL_PARAMETERS,
    WIKIWIZ_CHECK_TOOL_PARAMETERS,
    WIKIWIZ_CAPTURE_TOOL_PARAMETERS,
  ]) {
    const compiled = compileWikiWizParameterMap(paramMap);
    assertSupportedWikiWizJsonSchema(compiled);
  }
  for (const outSchema of [
    NODE_READ_TOOL_OUTPUT_SCHEMA,
    WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA,
    WIKIWIZ_CHECK_TOOL_OUTPUT_SCHEMA,
    WIKIWIZ_CAPTURE_TOOL_OUTPUT_SCHEMA,
  ]) {
    assertSupportedWikiWizJsonSchema(outSchema);
  }

  // 4. PreToolUse harnesses & guarded git bash detector
  assert.deepEqual(PRE_TOOL_USE_HARNESSES, [
    "dsh",
    "claude-code",
    "cursor",
    "codex",
    "antigravity",
    "grok-build",
    "vscode",
    "windsurf",
    "kiro",
    "cline",
    "generic",
  ]);
  for (const h of PRE_TOOL_USE_HARNESSES) {
    assert.equal(isPreToolUseHarness(h), true);
  }
  assert.equal(isPreToolUseHarness("unknown-ide"), false);
  assert.equal(detectGuardedGitBashAction('git commit -m "init"'), "git commit");
  assert.equal(detectGuardedGitBashAction('echo "git commit"'), null);

  // 5. No-op LLM adapter & pruner budget helpers
  const noopLlm = createNoopLlmAdapter();
  assert.equal(noopLlm.isAvailable(), false);
  assert.equal(await noopLlm.resolveRoute(), null);
  assert.equal(
    await noopLlm.complete({
      system: "s",
      user: "u",
      maxTokens: 64,
      temperature: 0,
      purpose: "test",
    }),
    null,
  );
  assert.equal(estimateUtf8Tokens("abcd"), 1);
  assert.equal(measureToolPrunerBudget("hello").exceedsThreshold, false);

  // 6. Verify `build-host.mjs` and `build-client.mjs` resolve & bundle `@wikiwiz/runtime` and `@wikiwiz/ui`
  const packagesRoot = path.resolve(pkgRoot, "..");
  const importerFile = path.join(packagesRoot, "dsh-plugin/src/index.ts");
  const hostBundlerUrl = new URL(
    `file://${path.join(packagesRoot, "dsh-plugin/scripts/build-host.mjs")}`,
  ).href;
  const clientBundlerUrl = new URL(
    `file://${path.join(packagesRoot, "dsh-plugin/scripts/build-client.mjs")}`,
  ).href;
  const hostBundler = (await import(hostBundlerUrl)) as {
    resolveBundledSpecifier(spec: string, importer: string, root: string): string | null;
    bundleHostEntry(opts: { entryFilePath: string; packagesRoot: string }): {
      bundleText: string;
      bundledModuleIds: string[];
    };
  };
  const clientBundler = (await import(clientBundlerUrl)) as {
    resolveBundledSpecifier(spec: string, importer: string, root: string): string | null;
    bundleClientEntry(opts: { entryFilePath: string; packageId: string; packagesRoot: string }): {
      bundleText: string;
      bundledModuleIds: string[];
      externalModules: string[];
    };
  };

  for (const spec of [
    "@wikiwiz/core",
    "@wikiwiz/runtime",
    "@wikiwiz/runtime/contracts",
    "@wikiwiz/runtime/contracts.js",
    "@wikiwiz/runtime/proposal-brief",
    "@wikiwiz/runtime/proposal-brief.js",
    "@wikiwiz/ui",
    "@wikiwiz/ui/contracts",
    "@wikiwiz/ui/contracts.js",
  ]) {
    const hostResolved = hostBundler.resolveBundledSpecifier(spec, importerFile, packagesRoot);
    const clientResolved = clientBundler.resolveBundledSpecifier(spec, importerFile, packagesRoot);
    assert.ok(hostResolved?.endsWith(".ts"), `host bundler must resolve ${spec}`);
    assert.ok(clientResolved?.endsWith(".ts"), `client bundler must resolve ${spec}`);
  }

  // Temp synthetic entry proving end-to-end zero-external-dep bundling across `@wikiwiz/runtime` + `@wikiwiz/ui`
  const tmpDir = fs.mkdtempSync(path.join(packagesRoot, ".tmp-wos86-bundle-"));
  try {
    const hostEntry = path.join(tmpDir, "host-entry.ts");
    fs.writeFileSync(
      hostEntry,
      [
        'import { WIKIWIZ_CANONICAL_TOOL_NAMES } from "@wikiwiz/runtime";',
        'import { WIKIWIZ_COMPACT_VIEWPORT_MAX_PX } from "@wikiwiz/ui/contracts";',
        'export const name = "test-host";',
        "export const inject = [];",
        "export function apply() { return [WIKIWIZ_CANONICAL_TOOL_NAMES.length, WIKIWIZ_COMPACT_VIEWPORT_MAX_PX]; }",
      ].join("\n"),
      "utf8",
    );
    const builtHost = hostBundler.bundleHostEntry({ entryFilePath: hostEntry, packagesRoot });
    assert.ok(builtHost.bundledModuleIds.some((id) => id.startsWith("runtime/src/")));
    assert.ok(builtHost.bundledModuleIds.some((id) => id.startsWith("ui/src/")));

    const clientEntry = path.join(tmpDir, "client-entry.ts");
    fs.writeFileSync(
      clientEntry,
      [
        'import { WIKIWIZ_RPC_METHODS } from "@wikiwiz/runtime/contracts";',
        'import { stripCaptureProvenanceFooter } from "@wikiwiz/runtime/proposal-brief";',
        'import { WIKIWIZ_COMPACT_VIEWPORT_MAX_PX, buildDeterministicProposalHumanBrief } from "@wikiwiz/ui";',
        'export const count = WIKIWIZ_RPC_METHODS.length + WIKIWIZ_COMPACT_VIEWPORT_MAX_PX + stripCaptureProvenanceFooter("ok").length + (typeof buildDeterministicProposalHumanBrief === "function" ? 1 : 0);',
      ].join("\n"),
      "utf8",
    );
    const builtClient = clientBundler.bundleClientEntry({
      entryFilePath: clientEntry,
      packageId: "wikiwiz-dsh-plugin",
      packagesRoot,
    });
    assert.ok(builtClient.bundledModuleIds.some((id) => id.startsWith("runtime/src/")));
    assert.ok(builtClient.bundledModuleIds.includes("runtime/src/proposal-brief.ts"));
    assert.equal(
      builtClient.bundledModuleIds.includes("runtime/src/prompts.ts"),
      false,
      "browser bundle must not drag server-side LLM prompt templates from runtime/src/prompts.ts",
    );
    assert.ok(builtClient.bundledModuleIds.some((id) => id.startsWith("ui/src/")));
    assert.deepEqual(builtClient.externalModules, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Sprint 12 D015 contracts: Stop/SessionStart hooks, canonical SKILL.md, relatedDocs, Git sync & Inbox escalation", () => {
  assert.deepEqual(RATIFICATION_COMMIT_MODES, ["manual", "commit-on-ratify", "wiki-branch"]);
  assert.equal(DEFAULT_RATIFICATION_COMMIT_MODE, "manual");
  assert.equal(isRatificationCommitMode("manual"), true);
  assert.equal(WORKSPACE_COMMIT_WIKI_METHOD, "workspace.commitWiki");
  assert.deepEqual(UNCOMMITTED_WIKI_FILE_CATEGORIES, ["ratified-or-edited", "exploratory-note"]);
  assert.deepEqual(WIKIWIZ_CHECK_RELATED_DOC_MATCH_REASONS, ["scope", "keyword", "both"]);
  assert.deepEqual(STOP_HOOK_MATERIALITY_TRIGGERS, [
    "committed-changes",
    "architectural-or-infra-edit",
    "canonical-doc-overlap",
    "human-decision-cue",
  ]);
  for (const trigger of STOP_HOOK_MATERIALITY_TRIGGERS) {
    assert.equal(isStopHookMaterialityTrigger(trigger), true);
  }
  assert.equal(isStopHookMaterialityTrigger("bogus"), false);
  for (const provider of WIKIWIZ_BYOK_PROVIDERS) {
    assert.equal(isWikiWizByokProvider(provider), true);
  }
  assert.equal(isWikiWizByokProvider("local-magic"), false);

  // Canonical host-neutral SKILL.md invariants (`D015` + Antigravity YAML frontmatter landmine)
  assert.match(CANONICAL_WIKIWIZ_SKILL_MD, /^---\nname:\s*wikiwiz\ndescription:/u);
  assert.ok(
    CANONICAL_WIKIWIZ_SKILL_MD.length < WIKIWIZ_SKILL_MAX_CHARS,
    `CANONICAL_WIKIWIZ_SKILL_MD must stay < ${WIKIWIZ_SKILL_MAX_CHARS} chars, got ${CANONICAL_WIKIWIZ_SKILL_MD.length}`,
  );
  assert.match(CANONICAL_WIKIWIZ_SKILL_MD, /proposals_submit/);
  assert.match(CANONICAL_WIKIWIZ_SKILL_MD, /Mandatory Pre-Proposal, Pre-Plan & Pre-Ticketing Context Audit/);
  assert.match(CANONICAL_WIKIWIZ_SKILL_MD, /Mandatory End-of-Task & Pre-Commit Knowledge Sync/);
  assert.match(CANONICAL_WIKIWIZ_SKILL_MD, /`scopes`/);
  assert.equal(CANONICAL_WIKIWIZ_SKILL_MD.includes("@deepseek-ai/"), false);

  // Turn-1 Tripwire Map directs pre-proposal/plan/ticket checking, avoids raw `{...}` JSON
  // (`avoid-raw-compactjson-objects-in-dsh-tool-markdown-r`), and stays <= 250 tokens on both
  // 20-doc and 2,000-doc vaults (`D007`, `D008`, `WOS-177`).
  const small20DocMap = formatStaticTurn1TripwireMap({
    workspaceId: "small-20-doc",
    workspaceName: "Small Vault",
    scopeCounts: [
      { scope: "packages/runtime/**", landmineCount: 2, guardrailCount: 4, totalCount: 6 },
      { scope: "packages/ui/**", landmineCount: 1, guardrailCount: 3, totalCount: 4 },
      { scope: "domain:governance", landmineCount: 0, guardrailCount: 3, totalCount: 3 },
    ],
    totalGuardrailCount: 13,
    totalLandmineCount: 3,
    totalDecisionCount: 7,
    decisionIds: Array.from({ length: 7 }, (_, i) => `D${String(i + 1).padStart(3, "0")}-decision`),
    landmineIds: ["landmine-a", "landmine-b", "landmine-c"],
  });
  assert.match(small20DocMap.text, /proposing fixes\/plans\/tickets/u);
  assert.equal(small20DocMap.text.includes("{"), false, "Turn-1 map must avoid raw JSON braces");
  assert.ok(
    small20DocMap.tokensUsed <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
    `Expected 20-doc Turn-1 map <= ${WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS} tokens, got ${small20DocMap.tokensUsed}`,
  );

  const large2000DocMap = formatStaticTurn1TripwireMap({
    workspaceId: "enterprise-2000-doc",
    workspaceName: "Enterprise 2000-Doc Monorepo",
    scopeCounts: Array.from({ length: 80 }, (_, i) => ({
      scope: i % 2 === 0 ? `packages/pkg-${i}/**` : `domain:subsystem-${i}`,
      landmineCount: 5,
      guardrailCount: 20,
      totalCount: 25,
    })),
    totalGuardrailCount: 2000,
    totalLandmineCount: 400,
    totalDecisionCount: 120,
    decisionIds: Array.from({ length: 120 }, (_, i) => `D${String(i + 1).padStart(3, "0")}-decision`),
    landmineIds: Array.from({ length: 40 }, (_, i) => `landmine-rule-${i}`),
  });
  assert.match(large2000DocMap.text, /proposals_submit/);
  assert.match(large2000DocMap.text, /wikiwiz_capture/);
  assert.match(large2000DocMap.text, /proposing fixes\/plans\/tickets/u);
  assert.equal(large2000DocMap.text.includes("{"), false, "Turn-1 map must avoid raw JSON braces");
  assert.ok(
    large2000DocMap.tokensUsed <= WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS,
    `Expected 2000-doc Turn-1 map <= ${WIKIWIZ_TURN1_DOMAIN_MAP_MAX_TOKENS} tokens, got ${large2000DocMap.tokensUsed}`,
  );

  // Bounded prose-safe Stop hook continuation reason (`<= 350` tokens, zero raw JSON literals)
  const stopReason = formatStopHookContinuationReason({
    workspaceId: "wizmodget-com",
    workspaceName: "Wizmodget.com",
    triggers: ["committed-changes", "architectural-or-infra-edit"],
    changedPaths: ["wrangler.jsonc", "public/_redirects", "index.html"],
    candidateDocIds: [
      "home",
      "architecture-static-site-layout",
      "playbook-local-preview-and-deploy",
      "landmine-cloudflare-vercel-dns",
    ],
  });
  assert.ok(
    estimateUtf8Tokens(stopReason) <= STOP_HOOK_CONTINUATION_MAX_TOKENS,
    `Expected stop continuation <= ${STOP_HOOK_CONTINUATION_MAX_TOKENS} tokens`,
  );
  assert.equal(stopReason.includes("{"), false, "Stop continuation must remain prose-safe (no raw JSON)");
  assert.match(stopReason, /architecture-static-site-layout/);
  assert.match(stopReason, /proposals_submit/);

  // `D015` capture type defaults & Materiality Escalation Gate
  assert.equal(defaultNodeTypeForCaptureKind("decision-hint"), "decision");
  assert.equal(defaultNodeTypeForCaptureKind("landmine-trap"), "landmine");
  assert.equal(defaultNodeTypeForCaptureKind("design-research"), "evidence");
  assert.equal(defaultNodeTypeForCaptureKind("working-note"), "note");
  assert.equal(
    shouldEscalateCaptureToHumanInbox({ kind: "landmine-trap", candidateNodeType: "landmine" }),
    true,
  );
  assert.equal(
    shouldEscalateCaptureToHumanInbox({ kind: "decision-hint", candidateNodeType: "decision" }),
    true,
  );
  assert.equal(
    shouldEscalateCaptureToHumanInbox({ kind: "working-note", candidateNodeType: "note" }),
    false,
  );
  assert.equal(
    shouldEscalateCaptureToHumanInbox({ kind: "design-research", candidateNodeType: "evidence" }),
    false,
  );
});

test("@wikiwiz/runtime exports Sprint 16 folder-picker, cache invalidation, backup, and model helpers", () => {
  assert.equal(typeof isLocalDesktopPickerSupported, "function");
  assert.equal(typeof pickLocalDesktopFolder, "function");
  assert.equal(typeof invalidateAutoReviewCache, "function");
  assert.equal(typeof detectAvailableHostAgentCli, "function");
  assert.equal(typeof createHostAgentCliAdapter, "function");
  assert.equal(typeof connectUnifiedBackupAndMatch, "function");
  assert.equal(typeof listAvailableStarterModels, "function");
});

test("Sprint 19 WOS-201 runtime contracts lock 6-tool surface, extended check/node_read/search schemas, undoSweep & auto-update seams", () => {
  assert.deepEqual(WIKIWIZ_MODEL_FACING_TOOL_NAMES, [
    "wikiwiz_search",
    "node_read",
    "graph_impact",
    "wikiwiz_check",
    "wikiwiz_capture",
    "proposals_submit",
  ]);
  assert.deepEqual(WIKIWIZ_RETIRED_MODEL_TOOL_NAMES, ["context_compile"]);
  for (const name of WIKIWIZ_MODEL_FACING_TOOL_NAMES) {
    assert.equal(isWikiWizModelFacingToolName(name), true);
  }
  assert.equal(isWikiWizModelFacingToolName("context_compile"), false);
  assert.equal(isWikiWizRetiredModelToolName("context_compile"), true);
  assert.equal(isWikiWizRetiredModelToolName("wikiwiz_check"), false);

  // Extended wikiwiz_check, node_read & wikiwiz_search schemas stay DSH-safe
  assert.equal(WIKIWIZ_CHECK_INCLUDE_CONTEXT_TOKEN_BUDGET, 1800);
  assert.deepEqual(WIKIWIZ_CHECK_POSTURES, ["builder", "external-claims"]);
  assert.equal(isWikiWizCheckPosture("builder"), true);
  assert.equal(isWikiWizCheckPosture("external-claims"), true);
  assert.equal(isWikiWizCheckPosture("critic"), false);
  assert.deepEqual(WIKIWIZ_CHECK_RANKED_COMPACTION_MODES, ["full", "tiered-tail", "ids-only"]);
  assert.equal(NODE_READ_L2_MAX_CHARS, 7500);

  const checkSchema = compileWikiWizParameterMap(WIKIWIZ_CHECK_TOOL_PARAMETERS);
  assert.ok(checkSchema.properties?.include_context);
  assert.ok(checkSchema.properties?.posture);
  assertSupportedWikiWizJsonSchema(checkSchema);

  const nodeReadSchema = compileWikiWizParameterMap(NODE_READ_TOOL_PARAMETERS);
  assert.ok(nodeReadSchema.properties?.offset);
  assertSupportedWikiWizJsonSchema(nodeReadSchema);
  assertSupportedWikiWizJsonSchema(NODE_READ_TOOL_OUTPUT_SCHEMA);

  const searchSchema = compileWikiWizParameterMap(WIKIWIZ_SEARCH_TOOL_PARAMETERS);
  assert.ok(searchSchema.properties?.include_retired);
  assertSupportedWikiWizJsonSchema(searchSchema);
  assert.ok(WIKIWIZ_SEARCH_TOOL_OUTPUT_SCHEMA.properties?.tombstones);

  // Auto-update provenance & RPC seams
  assert.deepEqual(UPDATE_INSTALL_PROVENANCES, [
    "npm-global",
    "source-checkout",
    "ephemeral-npx",
    "vscode",
    "dsh",
    "unknown",
  ]);
  for (const prov of UPDATE_INSTALL_PROVENANCES) {
    assert.equal(isUpdateInstallProvenance(prov), true);
  }
  assert.equal(isUpdateInstallProvenance("homebrew"), false);
});
