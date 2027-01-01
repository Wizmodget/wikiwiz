import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { estimateTokens } from "@wikiwiz/core/contracts/index.js";
import { enMessages, zhMessages } from "@wikiwiz/ui/shell/locales.js";
import {
  AUDITED_DSH_RUNTIME_VERSION,
  BUNDLED_SKILL_RANK,
  clampSpineWidthPx,
  collectDshLlmStreamText,
  compileAuthorParameterMap,
  createDshUserMessage,
  createRpcErrorEnvelope,
  createRpcSuccessEnvelope,
  defineTool,
  DSH_ENGINES_RANGE,
  DSH_MANIFEST_VERSION,
  DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS,
  estimateUtf8Tokens,
  isWikiWebViewId,
  isWikiWizCanvasMode,
  isWikiWizRpcMethod,
  isWikiWizSpineTarget,
  isWysiwygBlockKind,
  measureToolPrunerBudget,
  PLATFORM_MODULES,
  PRIMER_READING_PATH_IDS,
  PRIMER_SECTION_IDS,
  PRIMER_SPINE_TARGET,
  WIKIWIZ_CANVAS_MODES,
  WIKIWIZ_HOST_TOOL_NAMES,
  WIKIWIZ_PACKAGE_ID,
  WIKIWIZ_PANEL_ID,
  WIKIWIZ_RPC_CLIENT_PATH,
  WIKIWIZ_RPC_METHODS,
  WIKIWIZ_RPC_ROUTE_PATH,
  WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID,
  WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS,
  WIKIWIZ_SIDEBAR_ORDER,
  WIKIWIZ_SPINE_WIDTH_BOUNDS,
  WYSIWYG_BLOCK_KINDS,
} from "../../src/contracts/index.js";
import type {
  CmdkPaletteProps,
  DshHostLlmService,
  InlineProposalSlotProps,
  PrimerViewProps,
  WikiWizCanvasMode,
  WikiWizSpineTarget,
  WysiwygBlock,
  WysiwygDocumentModel,
} from "../../src/contracts/index.js";
import { apply as applyHostPlugin, name as hostPluginName } from "../../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");

describe("wikiwiz-dsh-plugin manifest, assets & Cut 2 contracts", () => {
  it("enforces DSH 0.2.2-rc.1 package.json manifest & engines.dsh guardrails", () => {
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(PLUGIN_ROOT, "package.json"), "utf8"),
    ) as Record<string, any>;

    assert.equal(pkgJson.name, WIKIWIZ_PACKAGE_ID);
    assert.equal(pkgJson.type, "module");
    assert.equal(pkgJson.icon, "./icon.svg");
    assert.equal(pkgJson.engines?.dsh, DSH_ENGINES_RANGE);
    assert.equal(pkgJson.engines?.node, ">=22.16.0");
    assert.ok(
      !String(pkgJson.engines.dsh).startsWith("^0.2.2"),
      "engines.dsh must include 0.2.2-rc.1 prerelease and never use ^0.2.2",
    );
    assert.equal(pkgJson.peerDependencies, undefined);

    assert.equal(pkgJson.dsh?.manifestVersion, DSH_MANIFEST_VERSION);
    assert.equal(pkgJson.dsh?.bundle?.patch, "./cordis.patch.yml");
    assert.ok(
      Array.isArray(pkgJson.keywords) &&
        pkgJson.keywords.includes("dsh-plugin") &&
        pkgJson.keywords.includes("deepseek-harness"),
      "package.json keywords must include dsh-plugin and deepseek-harness for DSH auto-indexers",
    );
    assert.equal(pkgJson.dsh?.client?.platform, "web");
    assert.deepEqual(pkgJson.dsh?.client?.inject, [
      "@deepseek-ai/dsh-client-connection",
      "@deepseek-ai/dsh-client-locale",
      "@deepseek-ai/dsh-client-ui-layout",
      "@deepseek-ai/dsh-client-ui-sidebar",
    ]);

    assert.equal(pkgJson.exports?.["."]?.default, "./dist/index.js");
    assert.equal(pkgJson.exports?.["./client"]?.default, "./dist/client.js");
    assert.equal(pkgJson.exports?.["./locale/*.json"], "./locale/*.json");
    assert.equal(pkgJson.exports?.["./icon"], "./icon.svg");
    assert.equal(pkgJson.exports?.["./package.json"], "./package.json");
  });

  it("validates cordis.patch.yml, self-contained icon.svg (<= 256 KiB), and locale/{en,zh}.json", () => {
    const patchYml = fs.readFileSync(path.join(PLUGIN_ROOT, "cordis.patch.yml"), "utf8");
    assert.match(patchYml, /id:\s*wikiwiz/);
    assert.match(patchYml, /name:\s*['"]wikiwiz-dsh-plugin['"]/);
    assert.ok(
      !patchYml.includes("preset-standard"),
      "cordis.patch.yml must never override preset-standard (landmine-dsh-web-presets-and-tool-result-pruner)",
    );

    const iconPath = path.join(PLUGIN_ROOT, "icon.svg");
    const iconStat = fs.statSync(iconPath);
    assert.ok(iconStat.size > 0 && iconStat.size <= 256 * 1024);
    assert.equal(
      path.dirname(fs.realpathSync(iconPath)),
      fs.realpathSync(PLUGIN_ROOT),
    );
    const iconSvg = fs.readFileSync(iconPath, "utf8");
    assert.match(iconSvg, /^<svg\b/);
    assert.ok(
      !/(?:href|src)\s*=\s*['"]https?:|url\(\s*['"]?https?:/i.test(iconSvg),
      "icon.svg must not reference external resource URLs",
    );

    const enJson = JSON.parse(
      fs.readFileSync(path.join(PLUGIN_ROOT, "locale", "en.json"), "utf8"),
    ) as { meta: { title: string; description: string } };
    const zhJson = JSON.parse(
      fs.readFileSync(path.join(PLUGIN_ROOT, "locale", "zh.json"), "utf8"),
    ) as { meta: { title: string; description: string } };

    assert.deepEqual(enJson.meta, enMessages.meta);
    assert.deepEqual(zhJson.meta, zhMessages.meta);
    assert.equal(enJson.meta.title, "WikiWiz");
    assert.equal(zhJson.meta.title, "WikiWiz");
    assert.equal(enJson.meta.description.includes("WizOS"), false);
    assert.equal(zhJson.meta.description.includes("WizOS"), false);
  });

  it("locks SDK constants, defineTool parameter compilation, pruner headroom, and UTF-8 token parity", () => {
    assert.equal(AUDITED_DSH_RUNTIME_VERSION, "0.2.2-rc.1");
    assert.equal(WIKIWIZ_PANEL_ID, "wikiwiz");
    assert.equal(WIKIWIZ_SIDEBAR_ORDER, 20);
    assert.equal(BUNDLED_SKILL_RANK, 600);
    assert.equal(WIKIWIZ_RPC_ROUTE_PATH, "/api/wikiwiz/rpc");
    assert.equal(WIKIWIZ_RPC_CLIENT_PATH, "api/wikiwiz/rpc");
    assert.ok(!WIKIWIZ_RPC_CLIENT_PATH.startsWith("/"));
    assert.deepEqual(WIKIWIZ_HOST_TOOL_NAMES, [
      "context_compile",
      "node_read",
      "graph_impact",
      "proposals_submit",
    ]);
    assert.ok(
      !(PLATFORM_MODULES as readonly string[]).includes(
        "@deepseek-ai/dsh-client-ui-primitives",
      ),
    );

    const tool = defineTool<{ node_id: string; resolution?: string }, string>({
      name: "node_read",
      description: "Read a canonical WikiWiz node.",
      parameters: {
        node_id: { type: "string", required: true, description: "Canonical node ID" },
        resolution: { type: "string", enum: ["L0", "L1", "L2"] },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      async execute(args) {
        return `node:${args.node_id}`;
      },
    });

    assert.deepEqual(tool.parameters, {
      type: "object",
      properties: {
        node_id: { type: "string", description: "Canonical node ID" },
        resolution: { type: "string", enum: ["L0", "L1", "L2"] },
      },
      required: ["node_id"],
      additionalProperties: false,
    });

    assert.throws(
      () =>
        compileAuthorParameterMap({
          bad_optional: {
            type: "string",
            // @ts-expect-error verifying runtime guard against required: false
            required: false,
          },
        }),
      /required must be true when present/,
    );

    const sampleSamples = [
      "",
      "TOMBSTONE: D082 is superseded by D116.",
      "面向 WizOS 的编译型组织知识图谱与上下文包透镜 🚀",
    ];
    for (const sample of sampleSamples) {
      assert.equal(estimateUtf8Tokens(sample), estimateTokens(sample));
    }

    const headroomOk = measureToolPrunerBudget("x".repeat(4000));
    assert.equal(headroomOk.thresholdChars, DSH_STANDARD_TOOL_PRUNER_THRESHOLD_CHARS);
    assert.equal(headroomOk.headroomChars, 4192);
    assert.equal(headroomOk.exceedsThreshold, false);

    const headroomExceeded = measureToolPrunerBudget("x".repeat(8200));
    assert.equal(headroomExceeded.exceedsThreshold, true);
    assert.equal(headroomExceeded.headroomChars, -8);

    for (const method of WIKIWIZ_RPC_METHODS) {
      assert.equal(isWikiWizRpcMethod(method), true);
    }
    assert.equal(WIKIWIZ_RPC_METHODS.length, 52);
    assert.equal(isWikiWizRpcMethod("proposals.draftCombined"), true);
    assert.equal(isWikiWizRpcMethod("proposals.restoreSuperseded"), true);
    assert.equal(isWikiWizRpcMethod("changes.undoSweep"), true);
    assert.equal(isWikiWizRpcMethod("update.apply"), true);
    assert.equal(isWikiWizRpcMethod("app.copyText"), true);
    assert.equal(isWikiWizRpcMethod("proposals.getRevision"), true);
    assert.equal(isWikiWizRpcMethod("storage.getStatus"), true);
    assert.equal(isWikiWizRpcMethod("changes.listRecent"), true);
    assert.equal(isWikiWizRpcMethod("approvals.getSettings"), true);
    assert.equal(isWikiWizRpcMethod("workspace.discoverOpenFolders"), true);
    assert.equal(isWikiWizRpcMethod("onboarding.initialize"), true);
    assert.equal(isWikiWizRpcMethod("ai.saveApiKey"), true);
    assert.equal(isWikiWizRpcMethod("workspace.configurePlanning"), true);
    assert.equal(isWikiWizRpcMethod("workspace.register"), true);
    assert.equal(isWikiWizRpcMethod("app.checkUpdate"), true);
    assert.equal(isWikiWizRpcMethod("app.updateSettings"), true);
    assert.equal(isWikiWizRpcMethod("workspace.configureBoundary"), true);
    assert.equal(isWikiWizRpcMethod("workspace.commitWiki"), true);
    assert.equal(isWikiWizRpcMethod("telemetry.catchUp"), true);
    assert.equal(isWikiWizRpcMethod("metabolism.runNow"), true);
    assert.equal(isWikiWizRpcMethod("search.askCited"), true);
    assert.equal(isWikiWizRpcMethod("prose.simplify"), true);
    assert.equal(isWikiWizRpcMethod("home.bootstrap"), true);
    assert.equal(isWikiWizRpcMethod("ai.settings.get"), true);
    assert.equal(isWikiWizRpcMethod("ai.settings.update"), true);
    assert.equal(isWikiWizRpcMethod("onboarding.preview"), true);
    assert.equal(isWikiWizRpcMethod("onboarding.run"), true);
    assert.equal(isWikiWizRpcMethod("unknown.method"), false);
    assert.equal(isWikiWebViewId("atlas"), true);
    assert.equal(isWikiWebViewId("settings"), false);

    assert.deepEqual(WIKIWIZ_CANVAS_MODES, ["read", "flow"]);
    assert.equal(isWikiWizCanvasMode("read"), true);
    assert.equal(isWikiWizCanvasMode("flow"), true);
    assert.equal(isWikiWizCanvasMode("inbox"), false);

    const primerTarget: WikiWizSpineTarget = PRIMER_SPINE_TARGET;
    const catchUpTarget: WikiWizSpineTarget = { kind: "catchup" };
    const docTarget: WikiWizSpineTarget = {
      kind: "doc",
      nodeId: "D005-calm-two-mode-spine-and-inline-review",
    };
    assert.equal(isWikiWizSpineTarget(primerTarget), true);
    assert.equal(isWikiWizSpineTarget(catchUpTarget), true);
    assert.equal(isWikiWizSpineTarget(docTarget), true);
    assert.equal(isWikiWizSpineTarget({ kind: "doc", nodeId: "   " }), false);
    assert.equal(isWikiWizSpineTarget(null), false);

    assert.deepEqual(WIKIWIZ_SPINE_WIDTH_BOUNDS, { min: 220, max: 420, default: 268 });
    assert.equal(clampSpineWidthPx(undefined), 268);
    assert.equal(clampSpineWidthPx(180), 220);
    assert.equal(clampSpineWidthPx(500), 420);
    assert.equal(clampSpineWidthPx(312.4), 312);

    assert.deepEqual(WYSIWYG_BLOCK_KINDS, [
      "heading",
      "paragraph",
      "bullet-list",
      "ordered-list",
      "code-block",
      "blockquote",
      "table",
      "callout",
      "thematic-break",
    ]);
    for (const kind of WYSIWYG_BLOCK_KINDS) {
      assert.equal(isWysiwygBlockKind(kind), true);
    }
    assert.equal(isWysiwygBlockKind("iframe"), false);

    assert.deepEqual(PRIMER_SECTION_IDS, [
      "what-this-project-is",
      "key-architectural-choices",
      "reading-paths-by-goal",
      "live-status",
    ]);
    assert.deepEqual(PRIMER_READING_PATH_IDS, [
      "new-to-the-project",
      "codebase-and-guardrails",
      "how-learning-loops-work",
    ]);

    assert.match(
      WIKIWIZ_SEARCH_SHORTCUT_COMMAND_ID,
      /^[a-z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/u,
    );
    assert.equal("web:linux" in WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS, false);
    assert.deepEqual(WIKIWIZ_SEARCH_SHORTCUT_DEFAULTS["desktop:macos"], {
      code: "KeyK",
      modifiers: ["primary", "shift"],
    });

    const userMsg = createDshUserMessage({
      text: "<system-reminder>\nContext\n</system-reminder>",
      source: { kind: "wikiwiz-auto-context", form: "instructions" },
    });
    assert.equal(userMsg.role, "user");
    assert.ok(userMsg.id.length > 0);
    assert.equal(userMsg.source.kind, "wikiwiz-auto-context");

    // Compile-time structural check for Sprint 2 + Sprint 3 shared view & SDK contracts
    const checkSprintContracts = (
      mode: WikiWizCanvasMode,
      slot: InlineProposalSlotProps,
      palette: CmdkPaletteProps,
      primer: PrimerViewProps,
      block: WysiwygBlock,
      docModel: WysiwygDocumentModel,
      llm: DshHostLlmService,
    ): string =>
      `${mode}:${slot.targetNodeId}:${palette.open}:${typeof primer.onSelectDocument}:${block.kind}:${docModel.properties.id}:${typeof llm.stream}`;
    assert.equal(typeof checkSprintContracts, "function");

    const okEnv = createRpcSuccessEnvelope<"ProposalSubmit" extends never ? never : "proposals.submit">(
      "req-1",
      {
        proposal: {} as any,
      },
    );
    assert.equal(okEnv.ok, true);

    const errEnv = createRpcErrorEnvelope("req-2", "GOVERNANCE_VIOLATION", "Ratification required");
    assert.equal(errEnv.ok, false);
    assert.equal(errEnv.error.code, "GOVERNANCE_VIOLATION");
  });

  it("mounts the Host plugin cleanly in headless and connection-enabled contexts", async () => {
    assert.equal(hostPluginName, "wikiwiz");

    // 1. Headless composition without `connection` does not throw
    const disposeHeadless = applyHostPlugin({});
    disposeHeadless();

    // 2. Web/Desktop composition with `connection` registers `/api/wikiwiz/rpc`
    let registeredRoute: any = null;
    let routeDisposed = false;
    const disposeConnected = applyHostPlugin({
      inject(deps, callback) {
        assert.deepEqual(deps, ["connection"]);
        const innerDispose = callback({
          connection: {
            fetch: {
              register(route) {
                registeredRoute = route;
                return () => {
                  routeDisposed = true;
                };
              },
            },
          },
        });
        return () => {
          innerDispose?.();
        };
      },
    });

    assert.ok(registeredRoute, "expected /api/wikiwiz/rpc Fetch route to be registered");
    assert.equal(registeredRoute.path, "/api/wikiwiz/rpc");
    assert.deepEqual(registeredRoute.methods, ["POST"]);
    assert.equal(registeredRoute.requestBody, "buffered");

    const badJsonRes = await registeredRoute.fetch(
      new Request("http://127.0.0.1/api/wikiwiz/rpc", {
        method: "POST",
        body: "{not-json",
      }),
    );
    assert.equal(badJsonRes.status, 400);

    const unknownMethodRes = await registeredRoute.fetch(
      new Request("http://127.0.0.1/api/wikiwiz/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "1", method: "nonexistent.rpc", params: {} }),
      }),
    );
    assert.equal(unknownMethodRes.status, 404);

    // `WOS-5` replaced the `WOS-4` 501 UNIMPLEMENTED stub with the real Host service, and `D011`
    // (`WOS-74`) replaced the old NOT_FOUND answer for a non-vault workspace with the calm
    // `initialized: false` envelope. The default workspace is the Host process cwd, which carries
    // no `.wikiwiz/config.yaml` in this suite, so the dispatcher answers 200 with a synthetic
    // `0`-node summary (never a 501 stub, never an unhandled HTML 500, never VAULT_NOT_FOUND).
    const validRes = await registeredRoute.fetch(
      new Request("http://127.0.0.1/api/wikiwiz/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "2", method: "workspace.status", params: {} }),
      }),
    );
    assert.equal(validRes.status, 200);
    const validBody = await validRes.json();
    assert.equal(validBody.ok, true);
    assert.equal(validBody.id, "2");
    assert.equal(validBody.result.initialized, false);
    assert.equal(validBody.result.currentWorkspace.nodeCount, 0);
    assert.equal(validBody.result.availableWorkspaces.length, 1);

    disposeConnected();
    assert.equal(routeDisposed, true);
  });

  it("collects streamed DshHostLlmService text-delta and block-end chunks deterministically", async () => {
    async function* mockStream() {
      yield { type: "block-start" as const, index: 0, blockType: "reasoning" };
      yield { type: "reasoning-delta" as const, index: 0, text: "internal thought" };
      yield { type: "block-start" as const, index: 1, blockType: "text" };
      yield { type: "text-delta" as const, index: 1, text: "Hello " };
      yield { type: "text-delta" as const, index: 1, text: "WikiWiz!" };
      yield { type: "finish" as const, reason: { kind: "stop" as const } };
    }
    const collected = await collectDshLlmStreamText(mockStream());
    assert.equal(collected.text, "Hello WikiWiz!");
    assert.deepEqual(collected.finish, { kind: "stop" });
  });
});
