#!/usr/bin/env node
/**
 * Shared Zero-Dependency Bundling Primitives for `@wikiwiz/vscode` (`D013`, `WOS-91`).
 *
 * Both Code-OSS faces are produced by resolving a tiny module graph with TypeScript's own transpiler
 * and concatenating the result into one file, because `./Scripts/verify.sh` must stay 100% offline:
 * no `esbuild`, no `rollup`, no `@vscode/vsce`, only the workspace `typescript` dev dependency.
 *
 * - `scripts/build-extension.mjs` uses {@link bundleModuleGraph} with Node built-ins + `vscode` as
 *   externals and a CommonJS wrapper, matching the Code-OSS extension host module system.
 * - `scripts/build-webview.mjs` uses it with **no** externals at all (React aliased to
 *   `@wikiwiz/ui/standalone/*`) and an IIFE wrapper for a sandboxed Webview document.
 *
 * Resolution rules match `packages/dsh-plugin/scripts/build-{host,client}.mjs` so a workspace import
 * such as `@wikiwiz/runtime` maps to `packages/runtime/src/index.ts` in every bundler in this repo.
 */

import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PACKAGE_ROOT = path.resolve(HERE, "..");
export const PACKAGES_ROOT = path.resolve(PACKAGE_ROOT, "..");

/** Canonical `node:*` spellings, keyed by every spelling a source file may use. */
export const NODE_BUILTIN_CANONICAL = new Map(
  builtinModules.flatMap((mod) => {
    const bare = mod.startsWith("node:") ? mod.slice(5) : mod;
    const prefixed = `node:${bare}`;
    return [
      [bare, prefixed],
      [prefixed, prefixed],
    ];
  }),
);

/** Workspace packages bundled into these artifacts (never installed, never npm-resolved). */
export const BUNDLED_WORKSPACE_PACKAGES = Object.freeze({
  "@wikiwiz/core": "core",
  "@wikiwiz/runtime": "runtime",
  "@wikiwiz/ui": "ui",
});

function isFile(candidate) {
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
}

/**
 * Resolves a specifier stem to a real source file, preferring TypeScript over emitted JavaScript so a
 * bundle always reflects `src/` (and therefore never depends on `tsc` having run first).
 */
export function tryResolveFile(candidateBase) {
  const candidates = [candidateBase];
  const ext = path.extname(candidateBase);

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const stem = candidateBase.slice(0, -ext.length);
    candidates.unshift(`${stem}.ts`, `${stem}.tsx`);
  } else if (ext === ".jsx") {
    const stem = candidateBase.slice(0, -ext.length);
    candidates.unshift(`${stem}.tsx`, `${stem}.ts`);
  } else if (ext === "") {
    candidates.push(
      `${candidateBase}.ts`,
      `${candidateBase}.tsx`,
      `${candidateBase}.js`,
      `${candidateBase}.json`,
      path.join(candidateBase, "index.ts"),
      path.join(candidateBase, "index.tsx"),
      path.join(candidateBase, "index.js"),
    );
  }

  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return fs.realpathSync(candidate);
    }
  }
  return null;
}

/**
 * Resolves a workspace package specifier (`@wikiwiz/ui/standalone-dom`) to its `src/` file.
 *
 * The `exports` map in each `package.json` points at `dist/`, which a bundler must never read here:
 * the bundle is built from TypeScript sources so a stale `dist/` can never leak into a `.vsix`.
 */
export function resolveWorkspaceSpecifier(specifier, packagesRoot = PACKAGES_ROOT) {
  for (const [pkgName, pkgDir] of Object.entries(BUNDLED_WORKSPACE_PACKAGES)) {
    if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
      const sub = specifier === pkgName ? "index.js" : specifier.slice(`${pkgName}/`.length);
      return tryResolveFile(path.resolve(packagesRoot, pkgDir, "src", sub));
    }
  }
  return null;
}

/** Resolves one specifier against the file that imported it (`null` when unresolvable). */
export function resolveSpecifier(specifier, importerFilePath, packagesRoot = PACKAGES_ROOT) {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(path.dirname(importerFilePath), specifier);
    return tryResolveFile(base);
  }
  return resolveWorkspaceSpecifier(specifier, packagesRoot);
}

/** Stable bundle-internal module id: `packages/ui/src/shell/WikiWebShell.tsx`. */
export function toModuleId(absFilePath, packagesRoot = PACKAGES_ROOT) {
  const rel = path.relative(packagesRoot, absFilePath).split(path.sep).join("/");
  return rel.startsWith("..") ? path.basename(absFilePath) : rel;
}

function formatTranspileDiagnostics(diagnostics, fileName) {
  return ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: (file) => file,
    getCurrentDirectory: () => PACKAGE_ROOT,
    getNewLine: () => "\n",
  });
}

/**
 * Transpiles one source file to CommonJS and rewrites every `require("...")` call through an injected
 * resolver, with zero ESM syntax and zero bundler-runtime dependency.
 *
 * @param {{ absFilePath: string, sourceText: string, packagesRoot?: string, importMetaReplacement?: string, aliasMap?: Map<string, string> }} input
 */
export function transpileModuleToCjs({
  absFilePath,
  sourceText,
  packagesRoot = PACKAGES_ROOT,
  importMetaReplacement = "__BUNDLE_IMPORT_META_URL",
  aliasMap = new Map(),
}) {
  if (absFilePath.endsWith(".json")) {
    JSON.parse(sourceText);
    return {
      code: `module.exports = ${sourceText.trim()};\n`,
      localDeps: [],
      externals: [],
    };
  }

  const preparedSource = sourceText.replace(/\bimport\.meta\.url\b/g, importMetaReplacement);

  const transpiled = ts.transpileModule(preparedSource, {
    fileName: absFilePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      verbatimModuleSyntax: false,
      removeComments: false,
    },
    reportDiagnostics: true,
  });

  if (transpiled.diagnostics !== undefined && transpiled.diagnostics.length > 0) {
    throw new Error(
      `@wikiwiz/vscode bundler: TypeScript transpile error in ${absFilePath}:\n${formatTranspileDiagnostics(transpiled.diagnostics, absFilePath)}`,
    );
  }

  const cjsText = transpiled.outputText;
  const ast = ts.createSourceFile(
    `${absFilePath}.cjs`,
    cjsText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  const edits = [];
  const localDeps = [];
  const externals = new Set();

  /** @param {import("typescript").Node} node */
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    ) {
      if (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0])) {
        throw new Error(
          `@wikiwiz/vscode bundler: dynamic or invalid require() is forbidden (${absFilePath})`,
        );
      }
      const rawSpecifier = node.arguments[0].text;
      const specifier = aliasMap.get(rawSpecifier) ?? rawSpecifier;
      const builtin = NODE_BUILTIN_CANONICAL.get(specifier);
      if (builtin !== undefined) {
        externals.add(builtin);
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__externalRequire(${JSON.stringify(builtin)})`,
        });
        return;
      }
      const resolvedPath = resolveSpecifier(specifier, absFilePath, packagesRoot);
      if (resolvedPath === null) {
        externals.add(specifier);
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__externalRequire(${JSON.stringify(specifier)})`,
        });
        return;
      }
      const depModuleId = toModuleId(resolvedPath, packagesRoot);
      localDeps.push({ moduleId: depModuleId, absFilePath: resolvedPath });
      edits.push({
        start: node.getStart(ast),
        end: node.getEnd(),
        replacement: `__localRequire(${JSON.stringify(depModuleId)})`,
      });
    }
    ts.forEachChild(node, visit);
  };

  visit(ast);

  edits.sort((a, b) => b.start - a.start);
  let code = cjsText;
  for (const edit of edits) {
    code = code.slice(0, edit.start) + edit.replacement + code.slice(edit.end);
  }

  return { code, localDeps, externals: [...externals] };
}

/**
 * Walks the import graph from one entry file and returns every transpiled module.
 *
 * `resolveExternal` decides what may stay external for the target host; when it returns `null` the
 * specifier is folded into the bundle. Local resolution always wins over externals so a workspace
 * package can never be accidentally left dangling (`D013`: zero external npm dependencies).
 */
export function bundleModuleGraph({
  entryFilePath,
  extraEntryFilePaths = [],
  packagesRoot = PACKAGES_ROOT,
  allowedExternals = new Set(),
  aliasMap = new Map(),
  importMetaReplacement = "__BUNDLE_IMPORT_META_URL",
}) {
  const realEntry = fs.realpathSync(entryFilePath);
  const entryModuleId = toModuleId(realEntry, packagesRoot);
  const realExtraEntries = extraEntryFilePaths.map((filePath) => fs.realpathSync(filePath));
  const extraEntryModuleIds = realExtraEntries.map((filePath) => toModuleId(filePath, packagesRoot));
  const visited = new Map();
  const queue = [realEntry, ...realExtraEntries];
  const externalUsed = new Set();

  while (queue.length > 0) {
    const currentFile = queue.shift();
    const moduleId = toModuleId(currentFile, packagesRoot);
    if (visited.has(moduleId)) {
      continue;
    }
    const sourceText = fs.readFileSync(currentFile, "utf8");
    const compiled = transpileModuleToCjs({
      absFilePath: currentFile,
      sourceText,
      packagesRoot,
      importMetaReplacement,
      aliasMap,
    });
    for (const external of compiled.externals) {
      if (!allowedExternals.has(external)) {
        throw new Error(
          `@wikiwiz/vscode bundler: disallowed external module "${external}" imported from ${currentFile}; ` +
            `allowed externals are [${[...allowedExternals].join(", ")}]`,
        );
      }
      externalUsed.add(external);
    }
    visited.set(moduleId, compiled.code);
    for (const dep of compiled.localDeps) {
      if (!visited.has(dep.moduleId)) {
        queue.push(dep.absFilePath);
      }
    }
  }

  return {
    entryModuleId,
    extraEntryModuleIds,
    modules: [...visited.entries()].sort(([a], [b]) => a.localeCompare(b)),
    externals: [...externalUsed].sort(),
  };
}

/** Renders a module table plus a deterministic `__localRequire` runtime. */
export function renderModuleTable(modules) {
  return modules
    .map(
      ([moduleId, code]) =>
        `  ${JSON.stringify(moduleId)}: function(module, exports, __localRequire, __externalRequire) {\n${code}\n  }`,
    )
    .join(",\n");
}

/** Shared require shim text used by both wrappers. */
export function renderBundlerRuntime(modules) {
  return `const __modules = {\n${renderModuleTable(modules)}\n};\n\nconst __cache = Object.create(null);\n\nfunction __localRequire(moduleId) {\n  const cached = __cache[moduleId];\n  if (cached !== undefined) {\n    return cached.exports;\n  }\n  const factoryFn = __modules[moduleId];\n  if (typeof factoryFn !== "function") {\n    throw new Error("WikiWiz bundle: missing bundled module: " + moduleId);\n  }\n  const mod = { exports: {} };\n  __cache[moduleId] = mod;\n  factoryFn(mod, mod.exports, __localRequire, __externalRequire);\n  return mod.exports;\n}\n`;
}
