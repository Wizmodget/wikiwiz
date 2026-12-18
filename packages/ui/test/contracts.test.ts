import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildDeterministicProposalHumanBrief as runtimeBuildDeterministicProposalHumanBrief,
  resolveProposalEscalationKind as runtimeResolveProposalEscalationKind,
  stripCaptureProvenanceFooter as runtimeStripCaptureProvenanceFooter,
} from "@wikiwiz/runtime/proposal-brief";
import {
  DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS,
  DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT,
  WIKIWIZ_CANVAS_MODES,
  WIKIWIZ_COMPACT_VIEWPORT_MAX_PX,
  WIKIWIZ_SIDEBAR_MIN_VIEWPORT_PX,
  WikiWizRpcClientError,
  buildDeterministicProposalHumanBrief,
  clampSpineWidthPx,
  formatScopedSpineTopicKey,
  isCompactWikiWebViewport,
  isWikiWizCanvasMode,
  isWikiWizSpineTarget,
  resolveProposalEscalationKind,
  shouldFlattenSingleSpineTopic,
  shouldRenderInlineWordDiff,
  stripCaptureProvenanceFooter,
} from "../src/index.js";
import type {
  StandaloneMountHandle,
  WikiWebShellHostAdapter,
  WikiWizPostMessageBridge,
  WikiWizRpcTransport,
} from "../src/index.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

test("@wikiwiz/ui contracts lock dual-transport RPC, < 720px compact viewport, host adapter, and browser-safe purity", () => {
  for (const rel of ["src/contracts.ts", "src/index.ts", "src/react-ambient.d.ts"]) {
    const text = fs.readFileSync(path.join(pkgRoot, rel), "utf8");
    assert.equal(/(?:from|import|require\s*\()\s*["']node:/u.test(text), false, `${rel} must contain zero node:* imports`);
    assert.equal(text.includes("@deepseek-ai/"), false, `${rel} must contain zero @deepseek-ai/* strings`);
  }

  assert.equal(WIKIWIZ_COMPACT_VIEWPORT_MAX_PX, 720);
  assert.equal(WIKIWIZ_SIDEBAR_MIN_VIEWPORT_PX, 320);
  assert.equal(isCompactWikiWebViewport(360), true);
  assert.equal(isCompactWikiWebViewport(720), true);
  assert.equal(isCompactWikiWebViewport(721), false);
  assert.equal(isCompactWikiWebViewport(1440), false);
  assert.equal(isCompactWikiWebViewport(undefined), false);

  assert.equal(DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT, "api/wikiwiz/rpc");
  assert.equal(DEFAULT_WIKIWIZ_FETCH_RPC_ENDPOINT.startsWith("/"), false);
  assert.equal(DEFAULT_POST_MESSAGE_RPC_TIMEOUT_MS, 30_000);

  const clientErr = new WikiWizRpcClientError(
    { code: "GOVERNANCE_VIOLATION", message: "Read-only peer node" },
    403,
  );
  assert.equal(clientErr.code, "GOVERNANCE_VIOLATION");
  assert.equal(clientErr.status, 403);

  assert.deepEqual(WIKIWIZ_CANVAS_MODES, ["read", "flow"]);
  assert.equal(isWikiWizCanvasMode("read"), true);
  assert.equal(isWikiWizSpineTarget({ kind: "primer" }), true);
  assert.equal(isWikiWizSpineTarget({ kind: "doc", nodeId: "home" }), true);
  assert.equal(clampSpineWidthPx(100), 220);
  assert.equal(clampSpineWidthPx(999), 420);
  assert.equal(formatScopedSpineTopicKey("core", "storage"), "core/storage");
  assert.equal(shouldFlattenSingleSpineTopic(1), true);
  assert.equal(shouldRenderInlineWordDiff({ changedWordCount: 2, totalWordCount: 20 }), true);

  // Structural verification of transport, bridge, host-adapter, and standalone mount contracts
  const bridge: WikiWizPostMessageBridge = {
    postMessage() {},
    subscribe() {
      return () => {};
    },
  };
  const transport: WikiWizRpcTransport = {
    async send(request) {
      return {
        ok: false,
        id: request.id,
        error: { code: "UNIMPLEMENTED", message: "stub" },
      };
    },
  };
  const hostAdapter: WikiWebShellHostAdapter = {
    surface: "sidebar",
    colorScheme: "dark",
    locale: "en",
  };
  const mountHandle: StandaloneMountHandle = {
    update() {},
    focusTarget() {},
    setColorScheme() {},
    unmount() {},
  };
  assert.equal(typeof bridge.postMessage, "function");
  assert.equal(typeof transport.send, "function");
  assert.equal(hostAdapter.surface, "sidebar");
  assert.equal(typeof mountHandle.unmount, "function");

  // Single-source-of-truth guard (`WOS-94`): `@wikiwiz/ui` re-exports deterministic brief helpers
  // directly from `@wikiwiz/runtime/proposal-brief` with no duplicate local projection file.
  assert.equal(fs.existsSync(path.join(pkgRoot, "src/proposal-brief.ts")), false);
  assert.equal(buildDeterministicProposalHumanBrief, runtimeBuildDeterministicProposalHumanBrief);
  assert.equal(resolveProposalEscalationKind, runtimeResolveProposalEscalationKind);
  assert.equal(stripCaptureProvenanceFooter, runtimeStripCaptureProvenanceFooter);
});
