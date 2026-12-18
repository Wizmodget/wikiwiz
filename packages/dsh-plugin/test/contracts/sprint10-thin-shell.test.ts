/**
 * Sprint 10 Thin Cordis Host + Browser Shell Regression Guard (`D013`, `WOS-89`).
 *
 * Permanently locks the thin-shell architecture of `wikiwiz-dsh-plugin`:
 * 1. Duplicated UI (`src/client/views`, `src/client/design-system`, `src/client/shell/WikiWebShell.tsx`)
 *    and duplicated Host (`src/host/service/`, `src/host/tools/`, `src/metabolism/`) directories
 *    remain deleted — `@wikiwiz/ui` and `@wikiwiz/runtime` are the single canonical implementations.
 * 2. Both barrel (`@wikiwiz/ui/views/atlas`) and deep module (`@wikiwiz/ui/views/atlas/styles.js`)
 *    subpaths resolve cleanly through `@wikiwiz/ui/package.json#exports` under Node ESM and `NodeNext`.
 * 3. `dist/host-bundle.js` imports strictly `node:*` built-ins (zero external npm or `@wikiwiz/*`
 *    runtime specifiers) and `dist/client.js` externalizes strictly baseline `PLATFORM_MODULES`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { ATLAS_VIEW_CSS } from "@wikiwiz/ui/views/atlas/styles.js";
import { AtlasView } from "@wikiwiz/ui/views/atlas";
import { PLATFORM_MODULES } from "../../src/contracts/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "../../../..");
const SRC_ROOT = path.join(PLUGIN_ROOT, "src");

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(path.relative(SRC_ROOT, full).split(path.sep).join("/"));
    }
  }
  return out.sort();
}

describe("Sprint 10 Thin Cordis Shell Architecture (`D013`, `WOS-89`)", () => {
  it("keeps duplicated host, metabolism, view, and design-system trees deleted from packages/dsh-plugin/src", () => {
    for (const retiredPath of [
      "client/views",
      "client/design-system",
      "client/shell/WikiWebShell.tsx",
      "client/shell/error-boundary.tsx",
      "client/shell/locales.ts",
      "client/shell/state-persistence.ts",
      "client/shell/styles.ts",
      "host/service",
      "host/tools",
      "host/runtime.ts",
      "host/workspace-registry.ts",
      "host/workspace-telemetry.ts",
      "metabolism",
    ]) {
      assert.equal(
        fs.existsSync(path.join(SRC_ROOT, retiredPath)),
        false,
        `duplicated implementation path src/${retiredPath} must remain delegated & deleted`,
      );
    }

    const clientFiles = walkFiles(path.join(SRC_ROOT, "client"));
    assert.deepEqual(clientFiles, [
      "client/index.ts",
      "client/shell/WikiWizSidebarIcon.tsx",
      "client/shell/index.ts",
      "client/shell/rpc-client.ts",
      "client/shell/search-shortcut.ts",
    ]);

    const hostFiles = walkFiles(path.join(SRC_ROOT, "host"));
    assert.deepEqual(hostFiles, [
      "host/agent-workspace.ts",
      "host/ai-settings.ts",
      "host/auto-context.ts",
      "host/dsh-workspaces.ts",
      "host/index.ts",
      "host/llm.ts",
      "host/pre-execute-gate.ts",
      "host/rpc.ts",
      "host/service.ts",
      "host/session-distiller.ts",
      "host/skill.ts",
      "host/tools.ts",
    ]);
  });

  it("resolves both barrel and deep .js subpaths on @wikiwiz/ui cleanly under NodeNext", () => {
    assert.equal(typeof AtlasView, "function");
    assert.equal(typeof ATLAS_VIEW_CSS, "string");
    assert.ok(ATLAS_VIEW_CSS.includes(".ww-atlas"));
  });

  it("verifies zero-external-npm dist/host-bundle.js and PLATFORM_MODULES-only dist/client.js", () => {
    const hostBundle = fs.readFileSync(path.join(PLUGIN_ROOT, "dist", "host-bundle.js"), "utf8");
    const hostImports = [
      ...hostBundle.matchAll(/^\s*import\s+[^"']*from\s+["']([^"']+)["']/gmu),
    ].map((m) => m[1] ?? "");
    assert.ok(hostImports.length > 0, "expected node:* imports in dist/host-bundle.js");
    for (const specifier of hostImports) {
      assert.ok(
        specifier.startsWith("node:"),
        `dist/host-bundle.js must import only node:* built-ins, saw "${specifier}"`,
      );
    }

    const clientBundle = fs.readFileSync(path.join(PLUGIN_ROOT, "dist", "client.js"), "utf8");
    const allowedExternals = new Set<string>(PLATFORM_MODULES);
    const externalRequires = [
      ...clientBundle.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/gu),
    ].map((m) => m[1] ?? "");
    for (const specifier of externalRequires) {
      assert.ok(
        allowedExternals.has(specifier),
        `dist/client.js may externalize only PLATFORM_MODULES, saw "${specifier}"`,
      );
    }
  });
});
