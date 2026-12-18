import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseWikiNode } from "@wikiwiz/core";
import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import {
  buildDeterministicOnboardingStarterPack,
  buildProjectOnboardingPrompt,
  computeExploratoryCaptureSimilarity,
  countHomeMarkdownBodyWords,
  createUninitializedWorkspaceSummary,
  DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD,
  findCoalescableExploratoryNode,
  formatPreExecuteTwoHorizonDenial,
  hasMissingHomeStorySections,
  hasTwoHorizonPmLeakage,
  HOME_RELATIVE_PATH,
  isOnboardingRunMode,
  isOnboardingSecretOrExcludedPath,
  isOnboardingSourceKind,
  isTrackerIssueCreationCall,
  isWikiWizRpcMethod,
  mergeExploratoryCaptureMarkdown,
  ONBOARDING_ALLOWED_COMPANION_NODE_TYPES,
  ONBOARDING_EXCLUDED_DIR_NAMES,
  ONBOARDING_MAX_STARTER_COMPANION_NODES,
  ONBOARDING_MIN_STARTER_COMPANION_NODES,
  ONBOARDING_RUN_MODES,
  ONBOARDING_SECRET_FILE_PATTERNS,
  ONBOARDING_SOURCE_KINDS,
  parseProjectOnboardingLlmOutput,
  TRACKER_ISSUE_CREATE_TOOL_NAMES,
  TWO_HORIZON_GOVERNANCE_NODE_IDS,
  WIKIWIZ_RPC_METHODS,
} from "../../src/contracts/index.js";
import type {
  ExploratoryCaptureCandidateNode,
  HomeViewProps,
  OnboardingPreviewParams,
  OnboardingPreviewResult,
  OnboardingRunParams,
  OnboardingRunResult,
  OnboardingStarterDraftSummary,
  WorkspaceStatusResult,
} from "../../src/contracts/index.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { createWikiWizHostService } from "../../src/host/service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");
const REPO_ROOT = (() => {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, "wiki"))) return override;
  const fallback = path.resolve(PLUGIN_ROOT, "../..");
  return fs.existsSync(path.join(fallback, "wiki")) ? fallback : "";
})();

describe("Sprint 8 Contracts (`D011`, `WOS-72`): Guided Brownfield Onboarding, Capture Coalescing & Two-Horizon Guardrails", () => {
  it("verifies D011, updated strategic bet / UI spec / decisions / home, and curated runtime landmines", (t) => {
    if (REPO_ROOT.length === 0) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    const d011Path = path.join(
      REPO_ROOT,
      "wiki/decisions/D011-guided-brownfield-onboarding-and-capture-coalescing.md",
    );
    assert.equal(fs.existsSync(d011Path), true, "expected D011 decision file in wiki/decisions/");
    const d011Raw = fs.readFileSync(d011Path, "utf8");
    assert.match(
      d011Raw,
      /^id:\s*D011-guided-brownfield-onboarding-and-capture-coalescing$/mu,
    );
    assert.match(d011Raw, /^status:\s*ratified-decision$/mu);
    assert.match(d011Raw, /^topic:\s*"DSH plugin & UI"$/mu);
    const navMatch = /^nav_title:\s*"([^"]+)"$/mu.exec(d011Raw);
    assert.ok(navMatch?.[1], "expected D011 nav_title");
    assert.ok(
      navMatch[1].length <= 34,
      `expected D011 nav_title <= 34 chars, got ${navMatch[1].length}`,
    );
    assert.match(d011Raw, /uninitialized_workspace_status_throws:\s*false/);
    assert.match(d011Raw, /onboarding_preview_llm_calls:\s*0/);
    assert.match(d011Raw, /onboarding_excludes_secrets_and_env:\s*true/);
    assert.match(d011Raw, /onboarding_starter_stages_in_inbox:\s*true/);
    assert.match(d011Raw, /inbox_recently_approved_default_expanded:\s*false/);
    assert.match(d011Raw, /coalesce_duplicate_exploratory_captures:\s*true/);
    assert.equal(d011Raw.includes("\u2014"), false, "D011 prose must contain zero em dashes");

    const betRaw = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/strategic-bets/bet-brownfield-project-onboarding.md"),
      "utf8",
    );
    assert.match(betRaw, /^delivery:\s*shipped$/mu);
    assert.match(betRaw, /linear:\/\/P-WOS-40/);
    assert.match(
      betRaw,
      /\[\[D011-guided-brownfield-onboarding-and-capture-coalescing\]\]/,
    );
    assert.equal(betRaw.includes("\u2014"), false);

    const uiSpecRaw = fs.readFileSync(
      path.join(REPO_ROOT, "wiki/specs/spec-human-ui-and-reading-ergonomics.md"),
      "utf8",
    );
    assert.match(uiSpecRaw, /inbox_recently_approved_default_expanded:\s*false/);
    assert.match(
      uiSpecRaw,
      /\[\[D011-guided-brownfield-onboarding-and-capture-coalescing\]\]/,
    );
    assert.equal(uiSpecRaw.includes("\u2014"), false);

    const homeRaw = fs.readFileSync(path.join(REPO_ROOT, HOME_RELATIVE_PATH), "utf8");
    assert.deepEqual(hasMissingHomeStorySections(homeRaw), []);
    const homeWords = countHomeMarkdownBodyWords(homeRaw);
    assert.ok(homeWords > 80 && homeWords <= 320, `expected home words in (80, 320], got ${homeWords}`);
    assert.equal(hasTwoHorizonPmLeakage(homeRaw), false);
    assert.equal(homeRaw.includes("\u2014"), false);

    // Consolidated & downstream-referenced wiki nodes from primary-checkout harvest
    for (const relPath of [
      "wiki/env-facts/env-fact-dsh-plugin-react-ambient-handler-surface.md",
      "wiki/landmines/landmine-css-template-literal-backticks.md",
      "wiki/landmines/landmine-linear-projectfilter-accessible-teams.md",
      "wiki/landmines/landmine-rpc-proposal-optional-field-guards.md",
      "wiki/landmines/hooks-after-early-returns-bypass-naive-vnode-harness.md",
      "wiki/landmines/host-runtime-must-not-climb-to-an-ancestor-vault-for.md",
      "wiki/notes/note-host-session-watermark-fallback.md",
    ]) {
      const fullPath = path.join(REPO_ROOT, relPath);
      assert.equal(fs.existsSync(fullPath), true, `expected curated node at ${relPath}`);
      const content = fs.readFileSync(fullPath, "utf8");
      assert.equal(content.includes("\u2014"), false, `${relPath} must contain zero em dashes`);
      assert.equal(
        /Captured live via `?wikiwiz_capture`?/iu.test(content),
        false,
        `${relPath} must contain zero wikiwiz_capture tags`,
      );
    }
  });

  it("locks onboarding.preview / onboarding.run RPC types, uninitialized workspace helper, client wrappers, and wired Host handlers", async () => {
    assert.deepEqual(ONBOARDING_SOURCE_KINDS, [
      "readme",
      "agent-guide",
      "doc",
      "adr",
      "manifest",
    ]);
    for (const kind of ONBOARDING_SOURCE_KINDS) {
      assert.equal(isOnboardingSourceKind(kind), true);
    }
    assert.equal(isOnboardingSourceKind("secret"), false);

    assert.deepEqual(ONBOARDING_RUN_MODES, ["starter-pack", "empty-vault"]);
    for (const mode of ONBOARDING_RUN_MODES) {
      assert.equal(isOnboardingRunMode(mode), true);
    }
    assert.equal(isOnboardingRunMode("auto-commit"), false);

    assert.equal(WIKIWIZ_RPC_METHODS.includes("onboarding.preview"), true);
    assert.equal(WIKIWIZ_RPC_METHODS.includes("onboarding.run"), true);
    assert.equal(isWikiWizRpcMethod("onboarding.preview"), true);
    assert.equal(isWikiWizRpcMethod("onboarding.run"), true);

    const uninitSummary = createUninitializedWorkspaceSummary({
      workspacePath: "/tmp/acme-payments",
    });
    assert.equal(uninitSummary.name, "acme-payments");
    assert.equal(uninitSummary.workspaceId, "acme-payments");
    assert.equal(uninitSummary.nodeCount, 0);
    assert.equal(uninitSummary.inheritedNodeCount, 0);
    assert.equal(uninitSummary.pendingProposalCount, 0);
    assert.equal(uninitSummary.needsReviewCount, 0);
    assert.equal(uninitSummary.unresolvedMissCount, 0);
    assert.equal(uninitSummary.commitSha, null);

    const uninitStatus: WorkspaceStatusResult = {
      activeScopeMode: "unified-wizos",
      currentWorkspace: uninitSummary,
      availableWorkspaces: [uninitSummary],
      initialized: false,
    };
    assert.equal(uninitStatus.initialized, false);

    // Client wrapper round-trip over mocked transport
    const capturedRequests: Array<{ method: string; params: unknown }> = [];
    const client = createWikiWizRpcClient({
      async fetchImpl(_input, init) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          id: string;
          method: string;
          params: unknown;
        };
        capturedRequests.push({ method: parsed.method, params: parsed.params });
        if (parsed.method === "onboarding.preview") {
          const preview: OnboardingPreviewResult = {
            workspacePath: "/tmp/acme-payments",
            projectName: "Acme Payments",
            alreadyInitialized: false,
            sources: [
              {
                relativePath: "README.md",
                kind: "readme",
                byteLength: 1024,
                summary: "Payment settlement service.",
              },
            ],
            recentCommitSubjects: ["Add idempotency key validation"],
            totalScannedBytes: 1024,
            aiSettings: {
              autoCaptureEnabled: true,
              backgroundModel: null,
              defaultModel: { provider: "deepseek", model: "deepseek-chat" },
              effectiveModel: { provider: "deepseek", model: "deepseek-chat" },
              availableModels: [],
              persistenceMode: "memory",
            },
          };
          return new Response(JSON.stringify({ ok: true, id: parsed.id, result: preview }), {
            status: 200,
          });
        }
        const runRes: OnboardingRunResult = {
          initialized: true,
          mode: "empty-vault",
          createdConfigPath: ".wikiwiz/config.yaml",
          stagedProposals: [],
          usedLlm: false,
        };
        return new Response(JSON.stringify({ ok: true, id: parsed.id, result: runRes }), {
          status: 200,
        });
      },
    });

    const previewResult = await client.previewOnboarding?.({
      workspacePath: "/tmp/acme-payments",
    });
    assert.equal(previewResult?.projectName, "Acme Payments");
    assert.equal(previewResult?.sources.length, 1);

    const runResult = await client.runOnboarding?.({
      workspacePath: "/tmp/acme-payments",
      mode: "empty-vault",
    });
    assert.equal(runResult?.initialized, true);
    assert.equal(runResult?.mode, "empty-vault");
    assert.deepEqual(
      capturedRequests.map((r) => r.method),
      ["onboarding.preview", "onboarding.run"],
    );

    // Compile-time structural check on HomeViewProps & OnboardingStarterDraftSummary
    const verifyViewTypes = (
      props: HomeViewProps,
      draft: OnboardingStarterDraftSummary,
      pParams: OnboardingPreviewParams,
      rParams: OnboardingRunParams,
    ): string => {
      const initFlag: boolean | undefined = props.workspaceInitialized;
      return `${String(initFlag)}:${typeof props.onOnboardingCompleted}:${draft.nodeId}:${pParams.workspacePath ?? ""}:${rParams.mode ?? "starter-pack"}`;
    };
    assert.equal(typeof verifyViewTypes, "function");

    // `WOS-74` replaced the compile-safe `UNIMPLEMENTED` stubs with the real Host handlers, so a
    // workspace path that does not exist is now an honest `NOT_FOUND` rather than a 501 stub.
    const hostHandle = createWikiWizHostService({
      defaultWorkspacePath: "/tmp/nonexistent-uninitialized-folder",
    });
    try {
      await assert.rejects(
        async () => hostHandle.service["onboarding.preview"]({}, {}),
        (err: unknown) => err instanceof WikiWizHostError && err.code === "NOT_FOUND",
      );
      await assert.rejects(
        async () => hostHandle.service["onboarding.run"]({ mode: "starter-pack" }, {}),
        (err: unknown) => err instanceof WikiWizHostError && err.code === "NOT_FOUND",
      );
    } finally {
      hostHandle.close();
    }
  });

  it("enforces secret/excluded path guards, onboarding prompt/parser bounds, Two-Horizon backlog rejection, and deterministic starter packs", () => {
    assert.ok(ONBOARDING_EXCLUDED_DIR_NAMES.includes("node_modules"));
    assert.ok(ONBOARDING_EXCLUDED_DIR_NAMES.includes(".git"));
    assert.ok(ONBOARDING_EXCLUDED_DIR_NAMES.includes("dist"));
    assert.ok(ONBOARDING_EXCLUDED_DIR_NAMES.includes(".worktrees"));
    assert.ok(ONBOARDING_SECRET_FILE_PATTERNS.length >= 5);
    assert.equal(ONBOARDING_MIN_STARTER_COMPANION_NODES, 3);
    assert.equal(ONBOARDING_MAX_STARTER_COMPANION_NODES, 6);
    assert.deepEqual(ONBOARDING_ALLOWED_COMPANION_NODE_TYPES, [
      "vision",
      "architecture",
      "playbook",
      "landmine",
    ]);

    // Blocked secret, credential, traversal, binary & excluded directory paths
    for (const blocked of [
      "",
      "../outside.md",
      ".env",
      ".env.local",
      ".env.production",
      "packages/api/.env.example",
      "certs/tls.pem",
      "keys/signing.key",
      "id_ed25519",
      ".npmrc",
      "config/client_secret.json",
      "deploy/aws-credentials.yaml",
      "node_modules/react/README.md",
      ".git/config",
      ".wikiwiz/staging.sqlite",
      "dist/index.js",
      ".worktrees/wos-72/README.md",
      "assets/logo.png",
      "pnpm-lock.yaml",
    ]) {
      assert.equal(
        isOnboardingSecretOrExcludedPath(blocked),
        true,
        `expected path "${blocked}" to be excluded`,
      );
    }

    // Allowed safe documentation & manifest paths
    for (const allowed of [
      "README.md",
      "AGENTS.md",
      "CLAUDE.md",
      "CONTRIBUTING.md",
      "ARCHITECTURE.md",
      "docs/overview.md",
      "docs/adr/0001-database.md",
      "package.json",
      "pnpm-workspace.yaml",
      "pyproject.toml",
      "Cargo.toml",
      "go.mod",
    ]) {
      assert.equal(
        isOnboardingSecretOrExcludedPath(allowed),
        false,
        `expected path "${allowed}" to be allowed`,
      );
    }

    const promptInput = {
      workspaceId: "ledger-core",
      projectName: "Ledger Core",
      owners: ["alice"],
      defaultScopes: ["domain:billing" as const],
      sources: [
        {
          relativePath: "README.md",
          kind: "readme" as const,
          summary: "Double-entry payment ledger written in TypeScript.",
          excerpt: "# Ledger Core\n\nLedger Core records immutable integer-cent journal entries.",
        },
        {
          relativePath: ".env.local",
          kind: "manifest" as const,
          excerpt: "DATABASE_URL=postgres://secret:password@prod/db",
        },
        {
          relativePath: "AGENTS.md",
          kind: "agent-guide" as const,
          excerpt: "Always run `pnpm test` before committing.",
        },
        {
          relativePath: "package.json",
          kind: "manifest" as const,
          excerpt: '{"name":"@acme/ledger-core","scripts":{"test":"node --test"}}',
        },
      ],
      recentCommitSubjects: [
        "ENG-204: Enforce integer minor-unit rounding",
        "Add idempotent webhook replay guard",
      ],
    };

    const prompt = buildProjectOnboardingPrompt(promptInput);
    assert.equal(prompt.purpose, "wikiwiz-project-onboarding");
    assert.equal(
      prompt.user.includes("DATABASE_URL"),
      false,
      "secret .env.local excerpt must never enter the LLM prompt",
    );
    assert.equal(
      prompt.user.includes("ENG-204"),
      false,
      "ticket IDs in git commit subjects must be stripped before prompting",
    );
    assert.ok(prompt.user.includes("Enforce integer minor-unit rounding"));

    // Valid LLM output round-trip (`home.md` + 4 typed starter nodes)
    const validLlmJson = {
      homeMarkdown: [
        "# Home",
        "",
        "Ledger Core is the double-entry payment ledger for Acme ([[vision-ledger-core]]).",
        "",
        "## History",
        "",
        "Ledger Core started around immutable journal entries and integer minor units.",
        "",
        "## Principles and values",
        "",
        "Every balance change records balanced debit and credit legs.",
        "",
        "## Current state",
        "",
        "The service ships journal posting and webhook replay guards ([[arch-ledger-posting]], [[playbook-ledger-testing]], [[landmine-float-currency]]).",
        "",
        "## Future direction",
        "",
        "Upcoming work expands multi-currency settlement boundaries.",
      ].join("\n"),
      companionNodes: [
        {
          id: "vision-ledger-core",
          type: "vision",
          title: "Vision: Immutable Double-Entry Ledger",
          navTitle: "Ledger Core vision",
          topic: "Strategy & mission",
          scopes: ["domain:billing"],
          rationale: "Captures Ledger Core's core accounting guarantee for new engineers.",
          body: "## Purpose\n\nLedger Core records every movement of funds as balanced immutable journal legs.",
        },
        {
          id: "arch-ledger-posting",
          type: "architecture",
          title: "Architecture: Journal Posting Pipeline",
          navTitle: "Journal posting pipeline",
          topic: "System architecture",
          scopes: ["domain:billing", "path:src/posting/**"],
          rationale: "Documents the posting pipeline and idempotency boundary.",
          body: "## Pipeline\n\nPosting validates idempotency keys before committing journal rows ([[vision-ledger-core]]).",
        },
        {
          id: "playbook-ledger-testing",
          type: "playbook",
          title: "Playbook: Running Ledger Verification",
          navTitle: "Ledger verification",
          topic: "Workflows",
          scopes: ["domain:billing"],
          rationale: "Captures the local test command from AGENTS.md.",
          body: "## Verification\n\nRun `pnpm test` locally before landing changes to [[arch-ledger-posting]].",
        },
        {
          id: "landmine-float-currency",
          type: "landmine",
          title: "Landmine: Never Use IEEE-754 Floats for Currency Amounts",
          navTitle: "No float currency math",
          topic: "Engineering guardrails",
          scopes: ["path:src/**"],
          rationale: "Prevents binary floating-point rounding drift in ledger balances.",
          body: "## The Trap\n\nRepresenting cents as JavaScript floats corrupts balances — store `bigint` minor units instead.",
        },
      ],
    };

    const parsedPack = parseProjectOnboardingLlmOutput(
      `<project_onboarding>${JSON.stringify(validLlmJson)}</project_onboarding>`,
      {
        projectName: "Ledger Core",
        defaultOwners: ["alice"],
        defaultScopes: ["domain:billing"],
      },
    );
    assert.ok(parsedPack !== null, "expected valid LLM starter pack to parse");
    assert.equal(parsedPack.companionDrafts.length, 4);
    assert.equal(parsedPack.allDrafts.length, 5);
    assert.equal(parsedPack.homeDraft.relativePath, "wiki/home.md");
    assert.match(parsedPack.homeDraft.humanBrief.context, /guided WikiWiz setup/i);

    for (const draft of parsedPack.allDrafts) {
      assert.equal(draft.proposedMarkdown.includes("\u2014"), false);
      assert.equal(hasTwoHorizonPmLeakage(draft.proposedMarkdown), false);
      assert.ok(draft.humanBrief.proposedChange.length >= 12);
      assert.ok(draft.humanBrief.whyItMatters.length >= 12);
      assert.ok(draft.humanBrief.whyHumanNeeded.length >= 12);

      const parsedNode = parseWikiNode({
        rawMarkdown: draft.proposedMarkdown,
        relativePath: draft.relativePath,
        workspaceId: "ledger-core",
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "worktree",
        commitSha: null,
        blobSha: null,
      });
      const errors = parsedNode.diagnostics.filter((d) => d.severity === "error");
      assert.deepEqual(errors, [], `expected 0 parse errors on ${draft.relativePath}`);
    }

    // Rejects < 3 companion nodes
    assert.equal(
      parseProjectOnboardingLlmOutput(
        `<project_onboarding>${JSON.stringify({
          ...validLlmJson,
          companionNodes: validLlmJson.companionNodes.slice(0, 2),
        })}</project_onboarding>`,
      ),
      null,
    );

    // Rejects Two-Horizon sprint backlogs / ticket IDs inside companion nodes (`D009`)
    assert.equal(
      parseProjectOnboardingLlmOutput(
        `<project_onboarding>${JSON.stringify({
          ...validLlmJson,
          companionNodes: [
            ...validLlmJson.companionNodes.slice(0, 3),
            {
              id: "playbook-sprint-backlog",
              type: "playbook",
              title: "Playbook: Active Sprint Backlog",
              body: "## Sprint Backlog\n\n- [ ] Ship WOS-88 (75% complete)",
            },
          ],
        })}</project_onboarding>`,
      ),
      null,
    );

    // Deterministic offline fallback starter pack
    const deterministicPack = buildDeterministicOnboardingStarterPack(promptInput);
    assert.equal(deterministicPack.companionDrafts.length, 4);
    assert.equal(deterministicPack.allDrafts.length, 5);
    for (const draft of deterministicPack.allDrafts) {
      assert.equal(hasTwoHorizonPmLeakage(draft.proposedMarkdown), false);
      assert.equal(draft.proposedMarkdown.includes("\u2014"), false);
      assert.equal(draft.proposedMarkdown.includes("DATABASE_URL"), false);
      const parsedNode = parseWikiNode({
        rawMarkdown: draft.proposedMarkdown,
        relativePath: draft.relativePath,
        workspaceId: "ledger-core",
        vaultRole: "product-workspace",
        inherited: false,
        sourceRef: "worktree",
        commitSha: null,
        blobSha: null,
      });
      assert.deepEqual(
        parsedNode.diagnostics.filter((d) => d.severity === "error"),
        [],
      );
    }
  });

  it("coalesces real near-duplicate exploratory captures while preserving distinct notes and D003 active-truth boundaries", () => {
    assert.equal(DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD, 0.52);

    // 1. Real duplicate pair: Inbox "Recently approved" collapses by default
    const simInbox = computeExploratoryCaptureSimilarity({
      titleA: 'Inbox "Recently approved" collapses by default',
      summaryA:
        'The Inbox "Recently approved" section must be expandable and collapsed by default so settled history never competes with pending reviews.',
      titleB: "Inbox 'Recently approved' section collapses by default",
      summaryB:
        "In the Inbox catchup view, the 'Recently approved' section starts collapsed with settled count visible at rest.",
    });
    assert.ok(simInbox >= DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD, `simInbox=${simInbox}`);

    // 2. Real duplicate pair: RPC proposal optional fields null-guard
    const simRpc = computeExploratoryCaptureSimilarity({
      titleA: "RPC proposal items can omit optional fields and null-guard render",
      summaryA:
        "Proposal items returned over RPC may omit optional fields, so client render code must null-guard every optional field.",
      titleB: "RPC proposal items can omit optional fields; !== null guards throw in render",
      summaryB:
        "Older InboxProposalItem payloads omit optional keys (undefined), so !== null guards throw inside render.",
    });
    assert.ok(simRpc >= DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD, `simRpc=${simRpc}`);

    // 3. Real duplicate cluster: Linear ProjectFilter rejects team field
    const simLinear = computeExploratoryCaptureSimilarity({
      titleA: "Linear ProjectFilter rejects the team field",
      summaryA:
        "Linear GraphQL IssueFilter supports filtering by team, whereas ProjectFilter does not and throws HTTP 400 if team is passed.",
      titleB: "Linear ProjectFilter uses accessibleTeams, not team",
      summaryB:
        "Linear's GraphQL ProjectFilter rejects team with an HTTP 400 validation error; use accessibleTeams instead.",
    });
    assert.ok(
      simLinear >= DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD,
      `simLinear=${simLinear}`,
    );

    // 4. Distinct observations sharing generic words ("AI", "tool") MUST NOT coalesce
    const simDistinctAi = computeExploratoryCaptureSimilarity({
      titleA: "Spine footer uses gear icon button for AI settings",
      summaryA: "Keep Sweeper once in the footer paired with a compact SVG gear icon button.",
      titleB: "Background AI popover uses human model names and hides jargon",
      summaryB: "Display human-friendly modelName labels in the Background AI settings popover.",
    });
    assert.ok(
      simDistinctAi < DEFAULT_EXPLORATORY_CAPTURE_SIMILARITY_THRESHOLD,
      `expected distinct AI notes not to coalesce, got ${simDistinctAi}`,
    );

    const existingNodes: readonly ExploratoryCaptureCandidateNode[] = [
      {
        id: "active-truth-guardrail",
        title: "RPC proposal items can omit optional fields and null-guard render",
        type: "landmine",
        status: "active-truth",
        relativePath: "wiki/landmines/active-truth-guardrail.md",
        summary: "Proposal items returned over RPC may omit optional fields.",
      },
      {
        id: "exploratory-rpc-guard",
        title: "RPC proposal items can omit optional fields and null-guard render",
        type: "landmine",
        status: "exploratory",
        relativePath: "wiki/landmines/exploratory-rpc-guard.md",
        summary: "Proposal items returned over RPC may omit optional fields.",
      },
    ];

    // Must match ONLY `status: "exploratory"` of matching `NodeType`, skipping `active-truth` (`D003`)
    const match = findCoalescableExploratoryNode({
      title: "RPC proposal items can omit optional fields; !== null guards throw in render",
      summary: "Use typeof checks instead of !== null guards on InboxProposalItem fields.",
      candidateNodeType: "landmine",
      targetChapter: "landmines",
      existingNodes,
    });
    assert.ok(match !== null);
    assert.equal(match.node.id, "exploratory-rpc-guard");

    // Never matches if only `active-truth` exists
    const activeOnlyMatch = findCoalescableExploratoryNode({
      title: "RPC proposal items can omit optional fields; !== null guards throw in render",
      summary: "Use typeof checks instead of !== null guards.",
      candidateNodeType: "landmine",
      existingNodes: existingNodes.slice(0, 1),
    });
    assert.equal(activeOnlyMatch, null);

    // Never coalesces Human-Ratified Zone types (`decision`, `spec`, `strategic-bet`)
    assert.equal(
      findCoalescableExploratoryNode({
        title: "Decision hint",
        summary: "Some ruling.",
        candidateNodeType: "decision",
        existingNodes: [
          {
            id: "d-temp",
            title: "Decision hint",
            type: "decision",
            status: "exploratory",
            relativePath: "wiki/decisions/d-temp.md",
          },
        ],
      }),
      null,
    );

    // Pure Markdown coalescer merges scopes, strips legacy tool tags, and appends novel detail once
    const existingMd = [
      "---",
      "id: exploratory-rpc-guard",
      "type: landmine",
      "status: exploratory",
      "owners: [john]",
      "scopes:",
      "  - domain:dsh-plugin",
      "---",
      "",
      "# RPC proposal items can omit optional fields",
      "",
      "Proposal items returned over RPC may omit optional fields, so render code must guard undefined.",
      "",
      "Captured live via `wikiwiz_capture` (landmine-trap).",
      "",
    ].join("\n");

    const merged = mergeExploratoryCaptureMarkdown({
      existingMarkdown: existingMd,
      incomingSummary:
        "InlineDocumentProposals catches render exceptions in its fetch try-block and resets to an empty array.",
      incomingScopes: ["domain:dsh-plugin", "path:packages/dsh-plugin/src/client/**"],
    });
    assert.equal(merged.includes("wikiwiz_capture"), false);
    assert.match(merged, / {2}- domain:dsh-plugin/);
    assert.match(merged, / {2}- path:packages\/dsh-plugin\/src\/client\/\*\*/);
    assert.equal(
      (merged.match(/domain:dsh-plugin/gu) ?? []).length,
      1,
      "existing scope must not be duplicated",
    );
    assert.match(merged, /InlineDocumentProposals catches render exceptions/);

    // Re-merging identical incoming summary is idempotent
    const mergedTwice = mergeExploratoryCaptureMarkdown({
      existingMarkdown: merged,
      incomingSummary:
        "InlineDocumentProposals catches render exceptions in its fetch try-block and resets to an empty array.",
      incomingScopes: ["domain:dsh-plugin"],
    });
    assert.equal(mergedTwice, merged);
  });

  it("detects Linear & GitHub tracker issue creation calls accurately and formats prose-safe Two-Horizon reminders", () => {
    assert.deepEqual(TRACKER_ISSUE_CREATE_TOOL_NAMES, [
      "mcp__linear__save_issue",
      "mcp__github__issue_write",
    ]);
    assert.deepEqual(TWO_HORIZON_GOVERNANCE_NODE_IDS, [
      "arch-federated-context-and-execution-seam",
      "D009-calm-collapsible-spine-narrative-home-and-pm-horizon-seam",
    ]);

    // Linear: creating a new issue (no `id`) -> true
    assert.equal(
      isTrackerIssueCreationCall("mcp__linear__save_issue", {
        team: "WizOS",
        title: "[Triage] Future feature idea",
      }),
      true,
    );
    assert.equal(
      isTrackerIssueCreationCall(
        "mcp__linear__save_issue",
        JSON.stringify({ team: "WizOS", title: "New ticket" }),
      ),
      true,
    );

    // Linear: updating an existing issue (`id` present) -> false
    assert.equal(
      isTrackerIssueCreationCall("mcp__linear__save_issue", {
        id: "WOS-72",
        state: "In Progress",
      }),
      false,
    );
    assert.equal(
      isTrackerIssueCreationCall(
        "mcp__linear__save_issue",
        JSON.stringify({ id: "WOS-72", state: "Done" }),
      ),
      false,
    );

    // GitHub: `method: "create"` -> true; `method: "update"` -> false
    assert.equal(
      isTrackerIssueCreationCall("mcp__github__issue_write", {
        method: "create",
        owner: "wizmodget",
        repo: "wikiwiz",
        title: "New issue",
      }),
      true,
    );
    assert.equal(
      isTrackerIssueCreationCall("mcp__github__issue_write", {
        method: "update",
        owner: "wizmodget",
        repo: "wikiwiz",
        issue_number: 42,
        state: "closed",
      }),
      false,
    );

    // Non-creation tools & malformed payloads -> false
    assert.equal(isTrackerIssueCreationCall("mcp__linear__list_issues", { team: "WizOS" }), false);
    assert.equal(isTrackerIssueCreationCall("write", { file_path: "a.md" }), false);
    assert.equal(isTrackerIssueCreationCall("mcp__linear__save_issue", "{bad-json"), false);
    assert.equal(isTrackerIssueCreationCall("mcp__linear__save_issue", null), false);

    // Denial message is concise and contains zero `{...}` JSON literals (`WOS-56` prose-safe rule)
    const denial = formatPreExecuteTwoHorizonDenial({
      toolName: "mcp__linear__save_issue",
    });
    assert.match(denial, /mcp__linear__save_issue/);
    assert.match(denial, /arch-federated-context-and-execution-seam/);
    assert.match(denial, /strategic-bet/);
    assert.match(denial, /node_read/);
    assert.equal(
      /[{}]/.test(denial),
      false,
      "Two-Horizon denial prose must contain zero brace JSON literals per WOS-56",
    );
  });
});
