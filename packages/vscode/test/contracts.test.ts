import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  WIKIWIZ_VSCODE_ALL_COMMAND_IDS,
  WIKIWIZ_VSCODE_COMMAND_IDS,
  WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID,
  WIKIWIZ_VSCODE_VIEW_IDS,
  WIKIWIZ_WEBVIEW_MESSAGE_TYPES,
  buildWebviewCspDirective,
  isWikiWizWebviewEnvelope,
  isWikiWizWebviewMessageType,
  resolveColorSchemeFromVscodeThemeKind,
} from "../src/index.js";
import type * as vscode from "vscode";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");

test("@wikiwiz/vscode contracts lock view/command IDs, 11 Webview envelopes, nonce CSP, and offline vscode types", () => {
  const contractsSrc = fs.readFileSync(path.join(pkgRoot, "src/contracts.ts"), "utf8");
  assert.equal(/(?:from|import|require\s*\()\s*["']node:/u.test(contractsSrc), false);
  assert.equal(contractsSrc.includes("@deepseek-ai/"), false);

  assert.equal(WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID, "wikiwiz.sidebarView");
  assert.equal(WIKIWIZ_VSCODE_VIEW_IDS.sidebarView, "wikiwiz.sidebarView");
  assert.deepEqual(WIKIWIZ_VSCODE_ALL_COMMAND_IDS, [
    "wikiwiz.openWorkspace",
    "wikiwiz.openInbox",
    "wikiwiz.search",
    "wikiwiz.runSweeper",
  ]);
  assert.equal(WIKIWIZ_VSCODE_COMMAND_IDS.openWorkspace, "wikiwiz.openWorkspace");
  assert.equal(WIKIWIZ_VSCODE_COMMAND_IDS.runSweeper, "wikiwiz.runSweeper");

  assert.deepEqual(WIKIWIZ_WEBVIEW_MESSAGE_TYPES, [
    "ww:rpc-request",
    "ww:rpc-response",
    "ww:ready",
    "ww:theme-sync",
    "ww:open-external",
    "ww:focus-target",
    "ww:copy-text",
    "ww:copy-text-result",
    "ww:visibility-changed",
    "ww:reload-window",
    "ww:open-extensions",
  ]);
  for (const t of WIKIWIZ_WEBVIEW_MESSAGE_TYPES) {
    assert.equal(isWikiWizWebviewMessageType(t), true);
    assert.equal(isWikiWizWebviewEnvelope({ type: t }), true);
  }
  assert.equal(isWikiWizWebviewEnvelope({ type: "unknown" }), false);
  assert.equal(isWikiWizWebviewEnvelope(null), false);

  assert.equal(resolveColorSchemeFromVscodeThemeKind(1), "light");
  assert.equal(resolveColorSchemeFromVscodeThemeKind(2), "dark");
  assert.equal(resolveColorSchemeFromVscodeThemeKind(3), "high-contrast");
  assert.equal(resolveColorSchemeFromVscodeThemeKind(4), "high-contrast");

  const csp = buildWebviewCspDirective({
    cspSource: "vscode-webview://1234",
    nonce: "nonce_abcdef1234567890",
  });
  assert.equal(
    csp,
    "default-src 'none'; img-src vscode-webview://1234 data:; style-src 'unsafe-inline'; script-src 'nonce-nonce_abcdef1234567890';",
  );
  assert.throws(() => buildWebviewCspDirective({ cspSource: "", nonce: "short" }));

  // Type-level check of offline structural `vscode` ambient declarations (`WebviewViewProvider`, `WebviewPanel`, `lm.selectChatModels`, `workspace.workspaceFolders`)
  const mockProvider: vscode.WebviewViewProvider = {
    resolveWebviewView() {},
  };
  const mockFolderCheck = (folders: typeof vscode.workspace.workspaceFolders): number =>
    folders?.length ?? 0;
  const mockLmCheck = (selectFn: typeof vscode.lm.selectChatModels): boolean =>
    typeof selectFn === "function";
  const mockClipboardCheck = (writeFn: typeof vscode.env.clipboard.writeText): boolean =>
    typeof writeFn === "function";

  assert.equal(typeof mockProvider.resolveWebviewView, "function");
  assert.equal(mockFolderCheck(undefined), 0);
  assert.equal(mockLmCheck((async () => []) as unknown as typeof vscode.lm.selectChatModels), true);
  assert.equal(
    mockClipboardCheck((async () => undefined) as unknown as typeof vscode.env.clipboard.writeText),
    true,
  );
});
