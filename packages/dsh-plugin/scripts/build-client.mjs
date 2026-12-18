#!/usr/bin/env node
/**
 * Zero-external-dependency Browser Lazy-CJS Bundler for `wikiwiz-dsh-plugin`.
 *
 * Compiles `src/client/index.ts` and its browser-safe transitive graph into a single
 * `dist/client.js` wrapped in `window.__ModuleLoader__.load({ id: 'wikiwiz-dsh-plugin', factory(require) { ... } })`.
 *
 * Enforces `landmine-dsh-client-lazy-cjs-and-ui-primitives-ban` at build time:
 * - Externalizes ONLY baseline `PLATFORM_MODULES` (`react`, `react/jsx-runtime`, `react-dom`, `react-dom/client`, `@deepseek-ai/cordis`, `zod`).
 * - Rejects `@deepseek-ai/dsh-client-ui-primitives` and all `@deepseek-ai/dsh-client-ui-*` runtime imports.
 * - Rejects `node:*` and Node built-in modules so Host-only code never leaks into the browser bundle.
 * - Verifies via TypeScript's AST parser that the final `dist/client.js` contains zero ESM syntax and a single top-level `window.__ModuleLoader__.load(...)` registration.
 */

import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, "..");
export const PACKAGES_ROOT = path.resolve(PLUGIN_ROOT, "..");

export const ALLOWED_PLATFORM_MODULES = Object.freeze([
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "zod",
]);

const ALLOWED_PLATFORM_SET = new Set(ALLOWED_PLATFORM_MODULES);
const NODE_BUILTIN_SET = new Set(
  builtinModules.flatMap((mod) => (mod.startsWith("node:") ? [mod, mod.slice(5)] : [mod, `node:${mod}`])),
);

function isBannedUiModule(specifier) {
  return (
    specifier === "@deepseek-ai/dsh-client-ui-primitives" ||
    specifier.startsWith("@deepseek-ai/dsh-client-ui-primitives/") ||
    specifier.startsWith("@deepseek-ai/dsh-client-ui-")
  );
}

function tryResolveFile(candidateBase) {
  const exactCandidates = [candidateBase];
  const ext = path.extname(candidateBase);

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const stem = candidateBase.slice(0, -ext.length);
    exactCandidates.unshift(`${stem}.ts`, `${stem}.tsx`);
  } else if (ext === ".jsx") {
    const stem = candidateBase.slice(0, -ext.length);
    exactCandidates.unshift(`${stem}.tsx`, `${stem}.ts`);
  } else if (ext === "") {
    exactCandidates.push(
      `${candidateBase}.ts`,
      `${candidateBase}.tsx`,
      `${candidateBase}.js`,
      `${candidateBase}.json`,
      path.join(candidateBase, "index.ts"),
      path.join(candidateBase, "index.tsx"),
      path.join(candidateBase, "index.js"),
    );
  }

  for (const candidate of exactCandidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return fs.realpathSync(candidate);
    }
  }
  return null;
}

const BUNDLED_WORKSPACE_PACKAGES = Object.freeze({
  "@wikiwiz/core": "core",
  "@wikiwiz/runtime": "runtime",
  "@wikiwiz/ui": "ui",
});

export function resolveBundledSpecifier(specifier, importerFilePath, packagesRoot) {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(path.dirname(importerFilePath), specifier);
    const resolved = tryResolveFile(base);
    if (!resolved) {
      throw new Error(
        `client bundler: unable to resolve "${specifier}" imported from ${importerFilePath}`,
      );
    }
    return resolved;
  }

  for (const [pkgName, pkgDir] of Object.entries(BUNDLED_WORKSPACE_PACKAGES)) {
    if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
      const sub = specifier === pkgName ? "index.js" : specifier.slice(`${pkgName}/`.length);
      const candidate = path.resolve(packagesRoot, pkgDir, "src", sub);
      const resolved = tryResolveFile(candidate);
      if (!resolved) {
        throw new Error(
          `client bundler: unable to resolve workspace specifier "${specifier}" (checked ${candidate}) from ${importerFilePath}`,
        );
      }
      return resolved;
    }
  }

  return null;
}

function toModuleId(absFilePath, packagesRoot) {
  const rel = path.relative(packagesRoot, absFilePath).split(path.sep).join("/");
  if (!rel.startsWith("..")) {
    return rel;
  }
  return path.basename(absFilePath);
}

function transpileAndRewriteModule({ absFilePath, sourceText, packagesRoot }) {
  if (absFilePath.endsWith(".json")) {
    JSON.parse(sourceText);
    return {
      code: `module.exports = ${sourceText.trim()};\n`,
      localDeps: [],
      externalDeps: [],
    };
  }

  const transpiled = ts.transpileModule(sourceText, {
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

  if (transpiled.diagnostics && transpiled.diagnostics.length > 0) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(transpiled.diagnostics, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => PLUGIN_ROOT,
      getNewLine: () => "\n",
    });
    throw new Error(`client bundler: TypeScript transpile error in ${absFilePath}:\n${formatted}`);
  }

  const cjsText = transpiled.outputText;
  const ast = ts.createSourceFile(`${absFilePath}.cjs`, cjsText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);

  const edits = [];
  const localDeps = [];
  const externalDeps = new Set();

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    ) {
      if (node.arguments.length !== 1) {
        throw new Error(
          `client bundler: invalid require() arity in ${absFilePath}`,
        );
      }
      const arg = node.arguments[0];
      if (!ts.isStringLiteralLike(arg)) {
        throw new Error(
          `client bundler: dynamic non-literal require() is forbidden in browser bundle (${absFilePath})`,
        );
      }
      const specifier = arg.text;

      if (isBannedUiModule(specifier)) {
        throw new Error(
          `client bundler: forbidden DSH UI module import "${specifier}" in ${absFilePath} (violates landmine-dsh-client-lazy-cjs-and-ui-primitives-ban)`,
        );
      }

      if (NODE_BUILTIN_SET.has(specifier)) {
        throw new Error(
          `client bundler: forbidden Node built-in import "${specifier}" in browser bundle (${absFilePath})`,
        );
      }

      if (ALLOWED_PLATFORM_SET.has(specifier)) {
        externalDeps.add(specifier);
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__platformRequire(${JSON.stringify(specifier)})`,
        });
      } else {
        const resolvedPath = resolveBundledSpecifier(specifier, absFilePath, packagesRoot);
        if (!resolvedPath) {
          throw new Error(
            `client bundler: disallowed external module "${specifier}" in ${absFilePath}; only baseline PLATFORM_MODULES (${ALLOWED_PLATFORM_MODULES.join(", ")}) may be externalized`,
          );
        }
        const depModuleId = toModuleId(resolvedPath, packagesRoot);
        localDeps.push({ moduleId: depModuleId, absFilePath: resolvedPath });
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__localRequire(${JSON.stringify(depModuleId)})`,
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(ast);

  edits.sort((a, b) => b.start - a.start);
  let rewritten = cjsText;
  for (const edit of edits) {
    rewritten = rewritten.slice(0, edit.start) + edit.replacement + rewritten.slice(edit.end);
  }

  return {
    code: rewritten,
    localDeps,
    externalDeps: [...externalDeps],
  };
}

/**
 * Verifies that an emitted `client.js` string obeys all DSH Lazy-CJS invariants.
 */
export function verifyLazyCjsBundle(bundleText, expectedPackageId) {
  if (bundleText.includes("@deepseek-ai/dsh-client-ui-primitives")) {
    throw new Error(
      "client bundle verification failed: contains forbidden @deepseek-ai/dsh-client-ui-primitives reference",
    );
  }

  const ast = ts.createSourceFile(
    "dist/client.js",
    bundleText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  for (const stmt of ast.statements) {
    if (
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isExportAssignment(stmt)
    ) {
      throw new Error(
        "client bundle verification failed: top-level ES module syntax detected in dist/client.js",
      );
    }
  }

  if (ast.statements.length !== 1 || !ts.isExpressionStatement(ast.statements[0])) {
    throw new Error(
      `client bundle verification failed: expected exactly 1 top-level window.__ModuleLoader__.load(...) statement, found ${ast.statements.length}`,
    );
  }

  const expr = ast.statements[0].expression;
  if (!ts.isCallExpression(expr) || expr.arguments.length !== 1 || !ts.isObjectLiteralExpression(expr.arguments[0])) {
    throw new Error(
      "client bundle verification failed: top-level statement must be window.__ModuleLoader__.load({ id, factory })",
    );
  }

  const calleeText = expr.expression.getText(ast);
  if (calleeText !== "window.__ModuleLoader__.load") {
    throw new Error(
      `client bundle verification failed: expected callee window.__ModuleLoader__.load, got ${calleeText}`,
    );
  }

  const configObj = expr.arguments[0];
  let foundId = null;
  let hasFactory = false;
  for (const prop of configObj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "id" &&
      ts.isStringLiteralLike(prop.initializer)
    ) {
      foundId = prop.initializer.text;
    }
    if (
      (ts.isMethodDeclaration(prop) || ts.isPropertyAssignment(prop)) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "factory"
    ) {
      hasFactory = true;
    }
  }

  if (foundId !== expectedPackageId) {
    throw new Error(
      `client bundle verification failed: expected ModuleLoader id "${expectedPackageId}", got ${JSON.stringify(foundId)}`,
    );
  }
  if (!hasFactory) {
    throw new Error("client bundle verification failed: missing factory(require) entry");
  }
}

/**
 * Bundles a browser entry file into a verified DSH Lazy-CJS bundle string.
 */
export function bundleClientEntry({
  entryFilePath,
  packageId,
  packagesRoot = PACKAGES_ROOT,
}) {
  const realEntry = fs.realpathSync(entryFilePath);
  const entryModuleId = toModuleId(realEntry, packagesRoot);

  const visited = new Map();
  const queue = [realEntry];
  const allExternalDeps = new Set();

  while (queue.length > 0) {
    const currentFile = queue.shift();
    const moduleId = toModuleId(currentFile, packagesRoot);
    if (visited.has(moduleId)) {
      continue;
    }
    const sourceText = fs.readFileSync(currentFile, "utf8");
    const compiled = transpileAndRewriteModule({
      absFilePath: currentFile,
      sourceText,
      packagesRoot,
    });
    visited.set(moduleId, compiled.code);
    for (const ext of compiled.externalDeps) {
      allExternalDeps.add(ext);
    }
    for (const dep of compiled.localDeps) {
      if (!visited.has(dep.moduleId)) {
        queue.push(dep.absFilePath);
      }
    }
  }

  const sortedEntries = [...visited.entries()].sort(([a], [b]) => a.localeCompare(b));
  const moduleTableSource = sortedEntries
    .map(
      ([modId, modCode]) =>
        `    ${JSON.stringify(modId)}: function(module, exports, __localRequire, __platformRequire) {\n${modCode}\n    }`,
    )
    .join(",\n");

  const allowedListJson = JSON.stringify(ALLOWED_PLATFORM_MODULES);

  const bundleText = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(packageId)},
  factory(require) {
    "use strict";
    const __ALLOWED_PLATFORM_MODULES = new Set(${allowedListJson});
    function __platformRequire(specifier) {
      if (!__ALLOWED_PLATFORM_MODULES.has(specifier)) {
        throw new Error(${JSON.stringify(`${packageId} client: disallowed external require: `)} + specifier);
      }
      return require(specifier);
    }
    const __modules = {
${moduleTableSource}
    };
    const __cache = Object.create(null);
    function __localRequire(moduleId) {
      const cached = __cache[moduleId];
      if (cached !== undefined) {
        return cached.exports;
      }
      const factoryFn = __modules[moduleId];
      if (typeof factoryFn !== "function") {
        throw new Error(${JSON.stringify(`${packageId} client: missing bundled module: `)} + moduleId);
      }
      const mod = { exports: {} };
      __cache[moduleId] = mod;
      factoryFn(mod, mod.exports, __localRequire, __platformRequire);
      return mod.exports;
    }
    return __localRequire(${JSON.stringify(entryModuleId)});
  }
});
`;

  verifyLazyCjsBundle(bundleText, packageId);

  return {
    bundleText,
    entryModuleId,
    bundledModuleIds: sortedEntries.map(([id]) => id),
    externalModules: [...allExternalDeps].sort(),
  };
}

export function buildPluginClientBundle() {
  const pkgJsonPath = path.join(PLUGIN_ROOT, "package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  const packageId = pkgJson.name;
  const entryFilePath = path.join(PLUGIN_ROOT, "src", "client", "index.ts");
  const distDir = path.join(PLUGIN_ROOT, "dist");
  const outJsPath = path.join(distDir, "client.js");
  const outDtsPath = path.join(distDir, "client.d.ts");

  const result = bundleClientEntry({
    entryFilePath,
    packageId,
    packagesRoot: PACKAGES_ROOT,
  });

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outJsPath, result.bundleText, "utf8");
  fs.writeFileSync(outDtsPath, 'export * from "./client/index.js";\n', "utf8");

  return {
    ...result,
    outJsPath,
    outDtsPath,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);

if (isMain) {
  const built = buildPluginClientBundle();
  console.log(
    `built ${path.relative(PLUGIN_ROOT, built.outJsPath)} (${built.bundledModuleIds.length} modules, externals: [${built.externalModules.join(", ")}])`,
  );
}
