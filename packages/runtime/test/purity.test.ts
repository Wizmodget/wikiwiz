/**
 * Zero-External & Zero-Harness Purity Gate (`D013`, `WOS-87`).
 *
 * `@wikiwiz/runtime` is the shared backend for DSH, the stdio MCP server, the Code-OSS extension,
 * and the CLI. It may import **only** Node built-ins and `@wikiwiz/core`:
 *
 * - zero host SDK packages (`@deepseek-ai/*`, `electron`, `vscode`, `cordis`);
 * - zero host home-directory environment reads;
 * - zero new npm runtime dependencies (`zero_new_npm_runtime_dependencies`);
 * - browser-safe entries (`contracts.ts`, `proposal-brief.ts`) with zero `node:*` imports.
 *
 * The gate is intentionally source-text based: a comment that names a host package is a real
 * regression risk because it usually precedes a real import one refactor later.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");
const srcRoot = path.join(pkgRoot, "src");

const ALLOWED_PACKAGE_PREFIXES = ["@wikiwiz/core"] as const;

function listSourceFiles(dir: string): readonly string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(absolute));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(absolute);
    }
  }
  return out.sort();
}

/** Every module specifier a TypeScript file references (`import`, `export … from`, dynamic import). */
function importSpecifiers(source: string): readonly string[] {
  const specifiers = new Set<string>();
  const patterns = [
    // `from` must be in keyword position: never preceded by a quote or an identifier character, so a
    // prompt word list containing the literal `"from"` cannot be mistaken for an import.
    /(?<!["'`\w])from[ \t]*["']([^"']+)["']/gu,
    /(?<!["'`\w])import[ \t]*\([ \t]*["']([^"']+)["'][ \t]*\)/gu,
    /(?<!["'`\w])import[ \t]*["']([^"']+)["']/gu,
    /(?<!["'`\w])require[ \t]*\([ \t]*["']([^"']+)["'][ \t]*\)/gu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      // A real module specifier is a single token; anything spanning a newline is prompt prose.
      if (specifier !== undefined && !specifier.includes("\n")) {
        specifiers.add(specifier);
      }
    }
  }
  return [...specifiers];
}

const sourceFiles = listSourceFiles(srcRoot);

test("runtime source imports only Node built-ins and @wikiwiz/core", () => {
  assert.ok(sourceFiles.length > 20, `expected the ported runtime surface, found ${sourceFiles.length} files`);
  for (const file of sourceFiles) {
    const source = fs.readFileSync(file, "utf8");
    const relative = path.relative(pkgRoot, file);
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        continue;
      }
      if (specifier === "node" || specifier.startsWith("node:")) {
        continue;
      }
      const allowed = ALLOWED_PACKAGE_PREFIXES.some(
        (prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`),
      );
      assert.ok(allowed, `${relative} imports disallowed package "${specifier}"`);
    }
  }
});

test("runtime source carries zero host-SDK strings and zero host home-directory reads", () => {
  const forbidden = [
    "@deepseek-ai/",
    "DSH_HOME",
    "process.env.ELECTRON",
    'from "electron"',
    'from "vscode"',
    'from "@deepseek-ai/cordis"',
  ];
  for (const file of sourceFiles) {
    const source = fs.readFileSync(file, "utf8");
    const relative = path.relative(pkgRoot, file);
    for (const needle of forbidden) {
      assert.equal(
        source.includes(needle),
        false,
        `${relative} contains forbidden host reference "${needle}"`,
      );
    }
  }
});

test("runtime declares no new npm runtime dependencies", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly peerDependencies?: Readonly<Record<string, string>>;
    readonly optionalDependencies?: Readonly<Record<string, string>>;
  };
  const declared = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
  };
  assert.deepEqual(Object.keys(declared).sort(), ["@wikiwiz/core"]);
});

test("the browser-safe contracts entry has zero node built-in imports", () => {
  const contractsSource = fs.readFileSync(path.join(srcRoot, "contracts.ts"), "utf8");
  for (const specifier of importSpecifiers(contractsSource)) {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      continue;
    }
    assert.equal(
      specifier.startsWith("node:"),
      false,
      `contracts.ts must stay browser-safe but imports "${specifier}"`,
    );
    assert.ok(
      specifier === "@wikiwiz/core" || specifier.startsWith("@wikiwiz/core/"),
      `contracts.ts imports "${specifier}"`,
    );
  }
  // `src/contracts.ts` may only star-re-export the browser-safe `@wikiwiz/core/contracts/*` modules:
  // re-exporting a node-bearing local sibling would drag `node:sqlite` into the browser bundle.
  const contractsReexports = [...contractsSource.matchAll(/export\s+\*\s+from\s+"([^"]+)"/gu)].map(
    (match) => match[1] ?? "",
  );
  for (const specifier of contractsReexports) {
    assert.ok(
      specifier.startsWith("@wikiwiz/core/contracts/"),
      `contracts.ts must not star-re-export "${specifier}"`,
    );
  }
});

test("the browser-safe proposal-brief entry imports only ./contracts.js with zero node built-ins", () => {
  const briefSource = fs.readFileSync(path.join(srcRoot, "proposal-brief.ts"), "utf8");
  assert.equal(
    /(?:from|import|require\s*\()\s*["']node:/u.test(briefSource),
    false,
    "proposal-brief.ts must stay 100% browser-safe",
  );
  for (const specifier of importSpecifiers(briefSource)) {
    assert.equal(
      specifier,
      "./contracts.js",
      `proposal-brief.ts must import only ./contracts.js (found "${specifier}")`,
    );
  }
});

test("documented module boundaries: writes are confined to the workspace root", () => {
  // Cheap structural guard: the two modules that write user-visible Markdown must both resolve a
  // vault-relative target before touching the filesystem, so no path can escape the vault.
  const writeSource = fs.readFileSync(path.join(srcRoot, "write.ts"), "utf8");
  assert.ok(writeSource.includes("resolveVaultWriteTarget"));
  assert.ok(writeSource.includes("writeVaultMarkdown"));
  const captureSource = fs.readFileSync(path.join(srcRoot, "capture.ts"), "utf8");
  assert.ok(captureSource.includes("resolveVaultWriteTarget"));
  assert.ok(captureSource.includes("writeVaultMarkdown"));
});
